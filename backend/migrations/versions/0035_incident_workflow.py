"""Add shared incident handling and versioned results."""
import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "incidents",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("location", sa.String(500), nullable=False),
        sa.Column("place_key", sa.String(500), nullable=False),
        sa.Column("category_id", sa.BigInteger(), sa.ForeignKey("categories.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("recurrence_of_id", sa.String(36), sa.ForeignKey("incidents.id", ondelete="RESTRICT")),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("round_number", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
    )
    op.create_index("ix_incidents_category_place_time", "incidents", ["category_id", "place_key", "occurred_at"])
    op.create_index("ix_incidents_recurrence", "incidents", ["recurrence_of_id"])
    op.create_table(
        "incident_links",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("incident_id", sa.String(36), sa.ForeignKey("incidents.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("ticket_id", sa.String(32), sa.ForeignKey("tickets.ticket_id", ondelete="CASCADE"), nullable=False),
        sa.Column("linked_by", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("linked_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("unlinked_at", sa.DateTime(timezone=True)),
        sa.Column("unlink_reason", sa.Text()),
    )
    op.create_index("uq_incident_active_ticket", "incident_links", ["ticket_id"], unique=True,
                    postgresql_where=sa.text("unlinked_at IS NULL"))
    op.create_index("ix_incident_links_incident", "incident_links", ["incident_id", "unlinked_at"])
    op.create_table(
        "incident_results",
        sa.Column("incident_id", sa.String(36), sa.ForeignKey("incidents.id", ondelete="RESTRICT"), primary_key=True),
        sa.Column("version", sa.Integer(), primary_key=True),
        sa.Column("round_number", sa.Integer(), nullable=False),
        sa.Column("public_facts", sa.Text(), nullable=False),
        sa.Column("confirmed_by", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "incident_commands",
        sa.Column("actor_id", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("operation", sa.String(64), primary_key=True),
        sa.Column("key", sa.String(128), primary_key=True),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("response", sa.JSON(), nullable=False),
    )
    op.alter_column("work_orders", "ticket_id", existing_type=sa.String(32), nullable=True)
    op.add_column("work_orders", sa.Column("incident_id", sa.String(36)))
    op.create_foreign_key("fk_work_orders_incident", "work_orders", "incidents", ["incident_id"], ["id"], ondelete="RESTRICT")
    op.add_column("work_orders", sa.Column("incident_round", sa.Integer()))
    op.create_check_constraint(
        "ck_work_orders_exact_owner", "work_orders",
        "(ticket_id IS NOT NULL AND incident_id IS NULL AND incident_round IS NULL) OR "
        "(ticket_id IS NULL AND incident_id IS NOT NULL AND incident_round IS NOT NULL)",
    )
    op.create_index("ix_work_orders_incident_round", "work_orders", ["incident_id", "incident_round"])
    op.create_index("uq_work_orders_incident_primary", "work_orders", ["incident_id", "incident_round"],
                    unique=True, postgresql_where=sa.text(
                        "task_type = 'primary' AND status IN ('pending', 'processing', 'submitted') AND incident_id IS NOT NULL",
                    ))


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM incidents)")):
        raise RuntimeError("Downgrading would discard incident business history")
    op.drop_index("uq_work_orders_incident_primary", table_name="work_orders")
    op.drop_index("ix_work_orders_incident_round", table_name="work_orders")
    op.drop_constraint("ck_work_orders_exact_owner", "work_orders", type_="check")
    op.drop_column("work_orders", "incident_round")
    op.drop_column("work_orders", "incident_id")
    op.alter_column("work_orders", "ticket_id", existing_type=sa.String(32), nullable=False)
    for table in ("incident_commands", "incident_results", "incident_links", "incidents"):
        op.drop_table(table)

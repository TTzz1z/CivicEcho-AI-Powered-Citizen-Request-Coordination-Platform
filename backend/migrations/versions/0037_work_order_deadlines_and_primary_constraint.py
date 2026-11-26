"""Store department deadlines and enforce one active primary per independent ticket."""
import sqlalchemy as sa
from alembic import op

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("ticket_rounds", sa.Column("accept_calendar_id", sa.BigInteger()))
    op.create_foreign_key("fk_ticket_round_accept_calendar", "ticket_rounds", "sla_calendars",
                          ["accept_calendar_id"], ["id"], ondelete="RESTRICT")
    op.add_column("work_orders", sa.Column("due_at", sa.DateTime(timezone=True)))
    op.create_index(
        "uq_work_orders_ticket_primary", "work_orders", ["ticket_id"], unique=True,
        postgresql_where=sa.text(
            "task_type = 'primary' AND status IN ('pending', 'processing', 'submitted') "
            "AND ticket_id IS NOT NULL AND completed_at IS NULL"
        ),
    )


def downgrade():
    if op.get_bind().scalar(sa.text(
        "SELECT EXISTS (SELECT 1 FROM work_orders WHERE due_at IS NOT NULL) OR "
        "EXISTS (SELECT 1 FROM ticket_rounds WHERE accept_calendar_id IS NOT NULL)"
    )):
        raise RuntimeError("Downgrading would discard published service and department deadlines")
    op.drop_index("uq_work_orders_ticket_primary", table_name="work_orders")
    op.drop_column("work_orders", "due_at")
    op.drop_column("ticket_rounds", "accept_calendar_id")

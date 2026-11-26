"""Separate assignments for individual verification from independent ticket access."""
import sqlalchemy as sa
from alembic import op

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("work_orders", sa.Column("verification_incident_id", sa.String(36)))
    op.create_foreign_key(
        "fk_work_orders_verification_incident", "work_orders", "incidents",
        ["verification_incident_id"], ["id"], ondelete="RESTRICT",
    )
    op.create_check_constraint(
        "ck_work_orders_verification_owner", "work_orders",
        "verification_incident_id IS NULL OR (ticket_id IS NOT NULL AND task_type = 'review')",
    )
    op.create_index("ix_work_orders_verification_incident", "work_orders", ["verification_incident_id"])
    # Releases that reached 0037 may already have created verification tasks.
    # The creation history and the link's validity at that moment identify them.
    op.execute("""
        UPDATE work_orders w
        SET verification_incident_id = (
            SELECT l.incident_id
            FROM incident_links l
            WHERE l.ticket_id = w.ticket_id
              AND l.linked_at <= w.created_at
              AND (l.unlinked_at IS NULL OR w.created_at < l.unlinked_at)
            ORDER BY l.linked_at DESC, l.id
            LIMIT 1
        )
        WHERE w.task_type = 'review'
          AND EXISTS (SELECT 1 FROM work_order_history h
                      WHERE h.work_order_id = w.id AND h.action = 'verify_individual')
    """)


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM work_orders WHERE verification_incident_id IS NOT NULL)")):
        raise RuntimeError("Downgrading would discard incident verification access boundaries")
    op.drop_index("ix_work_orders_verification_incident", table_name="work_orders")
    op.drop_constraint("ck_work_orders_verification_owner", "work_orders", type_="check")
    op.drop_column("work_orders", "verification_incident_id")

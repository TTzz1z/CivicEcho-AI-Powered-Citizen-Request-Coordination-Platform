"""Store versioned SLA calendars and ticket-round snapshots."""
import sqlalchemy as sa
from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "sla_calendars",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("timezone", sa.String(64), nullable=False),
        sa.Column("mode", sa.String(16), nullable=False),
        sa.Column("weekly", sa.JSON(), nullable=False),
        sa.Column("overrides", sa.JSON(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "ticket_rounds",
        sa.Column("ticket_id", sa.String(32), sa.ForeignKey("tickets.ticket_id", ondelete="CASCADE"), primary_key=True),
        sa.Column("number", sa.Integer(), primary_key=True),
        sa.Column("calendar_id", sa.BigInteger(), sa.ForeignKey("sla_calendars.id", ondelete="RESTRICT")),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("accept_due_at", sa.DateTime(timezone=True)),
        sa.Column("initial_resolve_due_at", sa.DateTime(timezone=True)),
        sa.Column("resolve_due_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("final_status", sa.String(32)),
        sa.Column("pauses", sa.JSON(), nullable=False),
        sa.Column("reply", sa.JSON()),
        sa.Column("legacy", sa.Boolean(), nullable=False),
    )
    op.create_index("uq_ticket_round_open", "ticket_rounds", ["ticket_id"], unique=True,
                    postgresql_where=sa.text("finished_at IS NULL"))
    op.execute("""
        INSERT INTO ticket_rounds (
            ticket_id, number, started_at, accept_due_at, resolve_due_at,
            finished_at, final_status, pauses, reply, legacy
        )
        SELECT ticket_id, handling_round, COALESCE(accepted_at, created_at), accept_due_at, resolve_due_at,
               CASE WHEN status IN ('resolved', 'closed', 'rejected')
                    THEN COALESCE(resolved_at, closed_at, updated_at) END,
               CASE WHEN status IN ('resolved', 'closed', 'rejected') THEN status END,
               CASE WHEN sla_paused_at IS NOT NULL AND status IN ('pending', 'accepted', 'assigned', 'processing')
                    THEN json_build_array(json_build_object('start', sla_paused_at, 'end', NULL,
                                                           'reason', sla_pause_reason))
                    ELSE '[]'::json END,
               CASE WHEN status IN ('resolved', 'closed') THEN json_build_object(
                   'public_reply', public_reply, 'resolution_summary', resolution_summary,
                   'resolution_outcome', resolution_outcome, 'resolution_measures', resolution_measures
               ) END,
               true
        FROM tickets
    """)


def downgrade():
    if op.get_bind().scalar(sa.text(
        "SELECT EXISTS (SELECT 1 FROM sla_calendars) OR "
        "EXISTS (SELECT 1 FROM ticket_rounds r JOIN tickets t USING (ticket_id) "
        "WHERE NOT r.legacy OR r.number <> t.handling_round OR r.initial_resolve_due_at IS NOT NULL)"
    )):
        raise RuntimeError("Downgrading would discard versioned SLA or ticket-round history")
    op.drop_table("ticket_rounds")
    op.drop_table("sla_calendars")

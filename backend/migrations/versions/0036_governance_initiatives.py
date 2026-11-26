"""Store governance initiatives and their traceable case sets."""
import sqlalchemy as sa
from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "initiatives",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("category_id", sa.BigInteger(), sa.ForeignKey("categories.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("place_key", sa.String(500), nullable=False),
        sa.Column("department_id", sa.BigInteger(), sa.ForeignKey("departments.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("owner_user_id", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("baseline_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("baseline_end", sa.DateTime(timezone=True), nullable=False),
        sa.Column("review_due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("implemented_at", sa.DateTime(timezone=True)),
        sa.Column("measures", sa.Text()),
        sa.Column("conclusion", sa.Text()),
        sa.Column("review_snapshot", sa.JSON()),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_initiatives_department_status", "initiatives", ["department_id", "status"])
    op.create_table(
        "initiative_incidents",
        sa.Column("initiative_id", sa.String(36), sa.ForeignKey("initiatives.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("incident_id", sa.String(36), sa.ForeignKey("incidents.id", ondelete="RESTRICT"), primary_key=True),
        sa.Column("linked_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_initiative_incidents_incident", "initiative_incidents", ["incident_id"])


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM initiatives)")):
        raise RuntimeError("Downgrading would discard governance history")
    op.drop_table("initiative_incidents")
    op.drop_table("initiatives")

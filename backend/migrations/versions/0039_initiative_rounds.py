"""Preserve initiative review rounds and their frozen membership."""
import sqlalchemy as sa
from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "initiative_rounds",
        sa.Column("initiative_id", sa.String(36), sa.ForeignKey("initiatives.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("number", sa.Integer(), primary_key=True),
        sa.Column("implemented_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("measures", sa.Text(), nullable=False),
        sa.Column("conclusion", sa.Text()),
        sa.Column("reviewed_at", sa.DateTime(timezone=True)),
        sa.Column("snapshot", sa.JSON()),
    )
    op.create_table(
        "initiative_legacy_reviews",
        sa.Column("initiative_id", sa.String(36), sa.ForeignKey("initiatives.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("conclusion", sa.Text()),
        sa.Column("snapshot", sa.JSON(), nullable=False),
    )
    op.execute("""INSERT INTO initiative_legacy_reviews (initiative_id, conclusion, snapshot)
               SELECT id, conclusion, review_snapshot FROM initiatives WHERE review_snapshot IS NOT NULL""")


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM initiative_rounds) OR EXISTS (SELECT 1 FROM initiative_legacy_reviews)")):
        raise RuntimeError("Downgrading would discard governance review history")
    op.drop_table("initiative_legacy_reviews")
    op.drop_table("initiative_rounds")

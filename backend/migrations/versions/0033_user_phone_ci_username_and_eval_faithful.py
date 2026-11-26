"""Add users.phone, case-insensitive username unique index, and nullable kb_eval_runs.answer_faithful."""

from alembic import op
import sqlalchemy as sa

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("phone", sa.String(length=32), nullable=True))
    op.create_index(
        "uq_users_username_lower",
        "users",
        [sa.text("lower(username)")],
        unique=True,
    )
    op.alter_column(
        "kb_eval_runs",
        "answer_faithful",
        existing_type=sa.Boolean(),
        nullable=True,
        server_default=None,
    )
    op.execute(
        """
        UPDATE kb_eval_runs
        SET answer_faithful = NULL
        WHERE answer_faithful IS FALSE
          AND metrics_json LIKE '%"answer_faithful": null%'
        """
    )


def downgrade():
    op.alter_column(
        "kb_eval_runs",
        "answer_faithful",
        existing_type=sa.Boolean(),
        nullable=True,
        server_default=sa.text("false"),
    )
    op.drop_index("uq_users_username_lower", table_name="users")
    op.drop_column("users", "phone")

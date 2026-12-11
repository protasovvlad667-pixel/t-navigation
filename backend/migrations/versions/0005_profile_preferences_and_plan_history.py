"""Add relocation, dorm, EGE, internship preferences to profiles and archived_at to user_plans."""

from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"


def upgrade():
    # Direct ADD COLUMN avoids SQLite batch table recreation (DROP TABLE profiles) when FK rows exist.
    op.add_column("profiles", sa.Column("relocation_pref", sa.String(length=24), nullable=False, server_default="home"))
    op.add_column("profiles", sa.Column("needs_dorm", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("profiles", sa.Column("ege_subjects", sa.JSON(), nullable=False, server_default="[]"))
    op.add_column("profiles", sa.Column("mock_ege_score", sa.Integer(), nullable=True))
    op.add_column("profiles", sa.Column("paid_internship_only", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("profiles", sa.Column("has_resume", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("user_plans", sa.Column("archived_at", sa.DateTime(), nullable=True))


def downgrade():
    op.drop_column("user_plans", "archived_at")
    op.drop_column("profiles", "has_resume")
    op.drop_column("profiles", "paid_internship_only")
    op.drop_column("profiles", "mock_ege_score")
    op.drop_column("profiles", "ege_subjects")
    op.drop_column("profiles", "needs_dorm")
    op.drop_column("profiles", "relocation_pref")

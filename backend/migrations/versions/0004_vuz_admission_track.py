"""Add vuz_admission_track column to profiles."""

from alembic import op
import sqlalchemy as sa

revision = "0004"
down_revision = "0003"


def upgrade():
    with op.batch_alter_table("profiles") as batch_op:
        batch_op.add_column(sa.Column("vuz_admission_track", sa.String(length=32), nullable=True))


def downgrade():
    with op.batch_alter_table("profiles") as batch_op:
        batch_op.drop_column("vuz_admission_track")

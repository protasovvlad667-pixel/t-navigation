"""Add admission_pdf_reviews table for Human-in-the-Loop (HITL) PDF rules moderation."""

from alembic import op
import sqlalchemy as sa

revision = "0006"
down_revision = "0005"


def upgrade():
    op.create_table(
        "admission_pdf_reviews",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("source_id", sa.String(length=96), nullable=True),
        sa.Column("institution_title", sa.String(length=240), nullable=False, server_default="Учебное заведение"),
        sa.Column("document_title", sa.String(length=260), nullable=False, server_default="Правила приёма (PDF)"),
        sa.Column("source_url", sa.String(length=500), nullable=False, server_default=""),
        sa.Column("kind", sa.String(length=24), nullable=False, server_default="university"),
        sa.Column("content_sha256", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="pending_review"),
        sa.Column("parser_mode", sa.String(length=32), nullable=False, server_default="pdf_deterministic"),
        sa.Column("pages_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("chars_per_page", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("confidence", sa.Float(), nullable=False, server_default="0"),
        sa.Column("jev_assessment", sa.JSON(), nullable=False),
        sa.Column("extracted_facts", sa.JSON(), nullable=False),
        sa.Column("extracted_programs", sa.JSON(), nullable=False),
        sa.Column("review_reason", sa.Text(), nullable=False, server_default=""),
        sa.Column("reviewed_by", sa.String(length=120), nullable=True),
        sa.Column("review_note", sa.Text(), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_admission_pdf_reviews_source_id", "admission_pdf_reviews", ["source_id"])
    op.create_index("ix_admission_pdf_reviews_content_sha256", "admission_pdf_reviews", ["content_sha256"])
    op.create_index("ix_admission_pdf_reviews_status", "admission_pdf_reviews", ["status"])


def downgrade():
    op.drop_index("ix_admission_pdf_reviews_status", table_name="admission_pdf_reviews")
    op.drop_index("ix_admission_pdf_reviews_content_sha256", table_name="admission_pdf_reviews")
    op.drop_index("ix_admission_pdf_reviews_source_id", table_name="admission_pdf_reviews")
    op.drop_table("admission_pdf_reviews")

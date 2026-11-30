"""Index Stronghold display catalog revisions by time within an upstream version."""

import sqlalchemy as sa
from alembic import op

revision = "20261130_0134"
down_revision = "20261124_0133"
branch_labels = None
depends_on = None

_VERSIONS = "arknights_stronghold_versions"


def upgrade():
    columns = sa.inspect(op.get_bind()).get_columns(_VERSIONS)
    if not any(column["name"] == "catalog_history" for column in columns):
        op.add_column(_VERSIONS, sa.Column("catalog_history", sa.JSON(none_as_null=True), nullable=True))


def downgrade():
    op.drop_column(_VERSIONS, "catalog_history")

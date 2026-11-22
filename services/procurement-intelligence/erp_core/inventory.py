from pydantic import Field

from erp_core.types import Model, Quantity


class InventorySKU(Model):
    sku: str = Field(min_length=1, max_length=128)
    designation: str = Field(min_length=1, max_length=2000)
    unit: str = Field(min_length=1, max_length=128)
    conversions: dict[str, Quantity] = Field(default_factory=dict)

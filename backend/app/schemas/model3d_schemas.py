from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field


GeometryFamilyLiteral = Literal[
    "seat_coccyx",
    "backrest_bolstered",
    "pillow_contoured",
    "wedge_block",
    "extruded_profile",
]


class DimsCmSchema(BaseModel):
    width: float
    depth: float
    height: float


class Model3DMetricsSchema(BaseModel):
    volumeCm3: float
    volumeLiters: float
    surfaceAreaCm2: float
    patternAreaCm2: float
    surfaceMatchPct: float
    dimsCm: DimsCmSchema
    estFoamWeightG: float
    isWatertight: bool = True


class Model3DSyncPayload(BaseModel):
    schemaVersion: str = "1.0"
    modelCode: str
    category: str = ""
    geometryFamily: str = "seat_coccyx"
    sourceType: str = "auto_generated"
    generationStatus: str = "ready"
    seamAllowanceCm: float = 0.0
    foamDensityKgM3: float = 50.0
    coverColorHex: str = "#283882"
    contourParams: Dict[str, Any] = Field(default_factory=dict)
    photoParams: Dict[str, Any] = Field(default_factory=dict)
    metrics: Model3DMetricsSchema
    updatedAt: str
    meshJson: Optional[Dict[str, Any]] = None


class Model3DGenerateRequest(BaseModel):
    geometryFamily: Optional[GeometryFamilyLiteral] = None
    seamAllowanceCm: float = Field(default=0.0, ge=0.0, le=2.0)
    bucketDepthCm: float = Field(default=0.0, ge=-2.5, le=2.5)
    foamDensityKgM3: float = Field(default=50.0, ge=15.0, le=150.0)
    foamCostPerKg: float = Field(default=145.0, ge=0.0, le=50000.0)
    useAiPhoto: bool = True


class Model3DSaveCalibrationRequest(BaseModel):
    geometryFamily: Optional[GeometryFamilyLiteral] = None
    seamAllowanceCm: float = Field(default=0.0, ge=0.0, le=2.0)
    bucketDepthCm: float = Field(default=0.0, ge=-2.5, le=2.5)
    rimFilletCm: Optional[float] = Field(default=None, ge=0.1, le=2.5)
    foamDensityKgM3: float = Field(default=50.0, ge=15.0, le=150.0)
    foamCostPerKg: float = Field(default=145.0, ge=0.0, le=50000.0)
    photoCalibrated: bool = True
    photoParams: Optional[Dict[str, Any]] = None
    notes: str = Field(default="", max_length=2000)


class Model3DCalibratePhotoRequest(BaseModel):
    extraPhotoDataUrls: List[str] = Field(default_factory=list, max_length=4)
    seamAllowanceCm: float = Field(default=0.0, ge=0.0, le=2.0)
    bucketDepthCm: float = Field(default=0.0, ge=-2.5, le=2.5)
    foamDensityKgM3: float = Field(default=50.0, ge=15.0, le=150.0)
    foamCostPerKg: float = Field(default=145.0, ge=0.0, le=50000.0)


class Model3DBatchRequest(BaseModel):
    categories: List[str] = Field(
        default_factory=lambda: ["Seats", "Pillows", "Supports"],
        min_length=1,
        max_length=20,
    )
    overwriteExisting: bool = False
    useAiPhoto: bool = True
    seamAllowanceCm: float = Field(default=0.0, ge=0.0, le=2.0)
    foamDensityKgM3: float = Field(default=50.0, ge=15.0, le=150.0)
    foamCostPerKg: float = Field(default=145.0, ge=0.0, le=50000.0)


class Model3DPushInspectoRequest(BaseModel):
    products: Optional[List[str]] = None

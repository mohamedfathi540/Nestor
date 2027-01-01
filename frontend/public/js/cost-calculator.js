export const DEFAULT_METERS_PER_KG = 3.0;
export const DEFAULT_COST_PER_KG = 180;
export const DEFAULT_ROLL_WIDTH_CM = 150;
export const DEFAULT_FOAM_COST_PER_KG = 145;

function toNonNegativeNumber(val, fallback) {
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function toPositiveNumber(val, fallback) {
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

/**
 * Convert fabric GSM (g/m²) and roll width (cm) to linear yield (meters per kg):
 *   weight of 1 linear meter (g) = GSM * (widthCm / 100)
 *   metersPerKg = 1000 / (GSM * widthCm / 100) = 100000 / (GSM * widthCm)
 */
export function gsmToMetersPerKg(gsm, widthCm = DEFAULT_ROLL_WIDTH_CM) {
  const g = Number(gsm);
  const w = Number(widthCm);
  if (!Number.isFinite(g) || g <= 0 || !Number.isFinite(w) || w <= 0) return 0;
  return 100000 / (g * w);
}

/**
 * Convert linear yield (meters per kg) and roll width (cm) to fabric GSM (g/m²):
 *   GSM = 100000 / (metersPerKg * widthCm)
 */
export function metersPerKgToGsm(metersPerKg, widthCm = DEFAULT_ROLL_WIDTH_CM) {
  const mpk = Number(metersPerKg);
  const w = Number(widthCm);
  if (!Number.isFinite(mpk) || mpk <= 0 || !Number.isFinite(w) || w <= 0) return 0;
  return 100000 / (mpk * w);
}

/**
 * Resolve yield-based weight & cost parameters for a material with safe fallbacks.
 * If metersPerKg is missing/invalid but specs.gsm is set, derives metersPerKg from GSM & width.
 */
export function resolveMaterialCostConfig(material, fallbackState = {}) {
  const widthCm = toPositiveNumber(
    material?.defaultWidthCm ?? fallbackState?.rollWidthCm,
    DEFAULT_ROLL_WIDTH_CM
  );
  const fallbackMetersPerKg = toPositiveNumber(
    fallbackState?.metersPerKg,
    DEFAULT_METERS_PER_KG
  );
  const fallbackCost = toNonNegativeNumber(
    fallbackState?.costPerKg,
    DEFAULT_COST_PER_KG
  );

  let metersPerKg = fallbackMetersPerKg;
  if (material && material.metersPerKg !== undefined && material.metersPerKg !== null && Number(material.metersPerKg) > 0) {
    metersPerKg = toPositiveNumber(material.metersPerKg, fallbackMetersPerKg);
  } else if (material?.specs?.gsm && Number(material.specs.gsm) > 0) {
    const derived = gsmToMetersPerKg(Number(material.specs.gsm), widthCm);
    if (derived > 0) metersPerKg = Number(derived.toFixed(2));
  }

  const gsmRaw = material?.specs?.gsm;
  const gsm = Number.isFinite(Number(gsmRaw)) && Number(gsmRaw) > 0
    ? Number(gsmRaw)
    : Math.round(metersPerKgToGsm(metersPerKg, widthCm));

  const costPerKg =
    material && material.costPerKg !== undefined && material.costPerKg !== null
      ? toNonNegativeNumber(material.costPerKg, fallbackCost)
      : fallbackCost;

  return { metersPerKg, gsm, costPerKg };
}

/**
 * Calculate yield-based fabric weight, used/wasted weight breakdown, and cost from nested marker length:
 *   markerLengthM      = markerLengthCm / 100
 *   layerWeightKg      = metersPerKg > 0 ? markerLengthM / metersPerKg : 0
 *   totalWeightKg      = layerWeightKg * layers
 *   usedWeightKg       = totalWeightKg * (utilization / 100)
 *   wasteWeightKg      = max(0, totalWeightKg - usedWeightKg)
 *   totalCostEgp       = totalWeightKg * costPerKg
 *   costPerUnit        = unitsCut > 0 ? totalCostEgp / unitsCut : 0
 */
export function calculateWeightCost({
  markerLengthCm = 0,
  layers = 0,
  metersPerKg = DEFAULT_METERS_PER_KG,
  costPerKg = DEFAULT_COST_PER_KG,
  unitsCut = 0,
  utilization = 0,
} = {}) {
  const safeMarkerCm = toNonNegativeNumber(markerLengthCm, 0);
  const markerLengthM = safeMarkerCm / 100;
  const safeLayers = toNonNegativeNumber(layers, 0);
  const safeMetersPerKg = toNonNegativeNumber(metersPerKg, DEFAULT_METERS_PER_KG);
  const safeCostPerKg = toNonNegativeNumber(costPerKg, DEFAULT_COST_PER_KG);
  const safeUnits = toNonNegativeNumber(unitsCut, 0);
  const utilPct = Math.min(100, toNonNegativeNumber(utilization, 0));
  const utilFrac = utilPct / 100;

  const layerWeightKg = safeMetersPerKg > 0 ? markerLengthM / safeMetersPerKg : 0;
  const totalWeightKg = layerWeightKg * safeLayers;
  const usedLayerWeightKg = layerWeightKg * utilFrac;
  const wasteLayerWeightKg = Math.max(0, layerWeightKg - usedLayerWeightKg);
  const usedWeightKg = totalWeightKg * utilFrac;
  const wasteWeightKg = Math.max(0, totalWeightKg - usedWeightKg);
  const totalCostEgp = totalWeightKg * safeCostPerKg;
  const usedCostEgp = usedWeightKg * safeCostPerKg;
  const wasteCostEgp = Math.max(0, totalCostEgp - usedCostEgp);
  const costPerUnit = safeUnits > 0 ? totalCostEgp / safeUnits : 0;

  return {
    markerLengthM,
    metersPerKg: safeMetersPerKg,
    costPerKg: safeCostPerKg,
    layerWeightKg,
    totalWeightKg,
    usedLayerWeightKg,
    wasteLayerWeightKg,
    usedWeightKg,
    wasteWeightKg,
    totalCostEgp,
    usedCostEgp,
    wasteCostEgp,
    costPerUnit,
  };
}

/**
 * Calculate estimated molded / cut memory-foam core cost from 3D volume weight:
 *   foamWeightKgPerUnit = estFoamWeightG / 1000
 *   foamCostPerUnitEgp  = foamWeightKgPerUnit * foamCostPerKg
 *   totalFoamCostEgp    = foamCostPerUnitEgp * unitsCut
 */
export function calculateFoamCoreCost({
  estFoamWeightG = 0,
  foamCostPerKg = DEFAULT_FOAM_COST_PER_KG,
  unitsCut = 1,
} = {}) {
  const safeWeightG = toNonNegativeNumber(estFoamWeightG, 0);
  const safeFoamRate = toNonNegativeNumber(foamCostPerKg, DEFAULT_FOAM_COST_PER_KG);
  const safeUnits = toNonNegativeNumber(unitsCut, 0);

  const foamWeightKgPerUnit = safeWeightG / 1000.0;
  const foamCostPerUnitEgp = foamWeightKgPerUnit * safeFoamRate;
  const totalFoamWeightKg = foamWeightKgPerUnit * safeUnits;
  const totalFoamCostEgp = foamCostPerUnitEgp * safeUnits;

  return {
    estFoamWeightG: safeWeightG,
    foamCostPerKg: safeFoamRate,
    foamWeightKgPerUnit,
    foamCostPerUnitEgp,
    totalFoamWeightKg,
    totalFoamCostEgp,
  };
}

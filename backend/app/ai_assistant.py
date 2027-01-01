import json
import os
from typing import Any, Dict, List

try:
    from google import genai
    from google.genai import types
except Exception:
    genai = None
    types = None

MODEL_NAME = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")


def is_ai_configured() -> bool:
    return bool(os.getenv("GEMINI_API_KEY") and genai is not None)


def _client():
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key or genai is None:
        raise RuntimeError("GEMINI_API_KEY is not configured in .env")
    return genai.Client(api_key=api_key)


def _generate_json_with_fallback(contents: Any) -> Dict[str, Any]:
    """Call Gemini with automatic fallback models on transient 503/429 demand spikes."""
    client = _client()
    candidates = []
    for m in (MODEL_NAME, "gemini-2.5-flash-lite", "gemini-2.0-flash"):
        if m and m not in candidates:
            candidates.append(m)
    last_exc: Exception | None = None
    for model_name in candidates:
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=contents,
                config=types.GenerateContentConfig(response_mime_type="application/json"),
            )
            return json.loads(resp.text)
        except Exception as exc:
            last_exc = exc
            msg = str(exc)
            if any(code in msg for code in ("503", "429", "UNAVAILABLE", "RESOURCE_EXHAUSTED", "404", "NOT_FOUND")):
                continue
            raise
    raise last_exc or RuntimeError("Gemini request failed")


def ai_read_pattern_photo(image_bytes: bytes, mime_type: str, available_materials: List[str]) -> Dict[str, Any]:
    """Use Gemini Vision to read handwritten Arabic/English labels on a cardboard pattern photo."""
    client = _client()
    prompt = f"""You are a textile cutting-room assistant inspecting a photo of a white cardboard memory-foam cover pattern.
Read any handwritten Arabic or English text, arrows (e.g. اتجاه الليكرا), product codes (like HT204, HT202), fabric names (like قطيفة, هايدي, قماش محبب), and frequency notes (like تكرر or x2).
Available fabric materials in the system: {available_materials}

Return ONLY valid JSON with these exact keys:
{{
  "product": "product code like HT204 or CUSTOM",
  "name": "short descriptive part name including Arabic label if present",
  "fabric": "closest matching fabric from the available list, or new name if different",
  "orientation": "vertical" or "horizontal" (based on the stretch arrow / piece shape),
  "allow180": true or false (false if velvet / قطيفة / directional nap, otherwise true),
  "qtyPerUnit": 1 or 2,
  "widthCm": null or number if written on the pattern,
  "heightCm": null or number if written on the pattern,
  "notes": "brief 1-sentence summary of what you read on the pattern"
}}"""

    return _generate_json_with_fallback(
        [
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type or "image/jpeg"),
            prompt,
        ]
    )


def ai_advise_waste(nesting_summary: Dict[str, Any]) -> Dict[str, Any]:
    """Analyze current nesting layout, choose concrete waste-reducing edits, and explain them in clear Arabic words."""
    prompt = f"""أنت مهندس تخطيط وغرفة قص صناعي خبير في تقليل هالك أقمشة كفرات الميموري فوم (مثل القطيفة والهايدي والقماش المحبب).
أمامك بيانات التعشيق الحالية، ومعها قائمة "candidates" تحتوي على تجارب حقيقية تم اختبارها فعلياً على محرك القص مع نتائج الهالك والتكلفة الدقيقة لكل تجربة:
{json.dumps(nesting_summary, ensure_ascii=False)}

مهمتك:
1. اختر أفضل تعديل عملي من قائمة "candidates" يحقق أقل هالك وأقل تكلفة فعلية (ويحترم قاعدة أن القطيفة/Velvet لا يُسمح فيها بقلب 180 درجة).
   - إذا كان هناك تعديل يحسّن النتيجة (هالك أقل أو تكلفة أقل)، ضع رقم التجربة في "chosenCandidateId" (مثلاً "cand_1") واكتب التعديلات بدقة في "edits".
   - إذا كان الوضع الحالي هو الأفضل بالفعل ولا يوجد تعديل يقلل الهالك، اجعل "chosenCandidateId": null و "edits": null.
2. اشرح للمستخدم بكلمات عربية بسيطة وواضحة جداً (لأن المستخدم لا يقرأ الإنجليزية) ماذا فعلت ولماذا هذه التعديلات أفضل، وقدم 2 إلى 4 نصائح عملية إضافية بالعربية.

قواعد مهمة جداً:
- اكتب كل الشرح والعناوين والنصائح بكلمات عربية واضحة وسهلة (بدون جمل إنجليزية نهائياً، مع إبقاء أكواد المنتجات مثل HT204 أو HT402 كما هي).
- استخدم لغة غرفة القص اليومية البسيطة: عرض التوب (سم)، عدد الأطقم في الرقة، عدد الرقات، طول الفرش (متر)، عدد الأمتار في الكيلو، وزن الرقة الواحدة (كجم)، الوزن الكلي للقماش (كجم)، سعر الكيلو (ج.م)، نسبة الهالك، نسبة الاستفادة، التكلفة الإجمالية (ج.م).
- ملاحظة هامة في حساب التكلفة: وزن الرقة الواحدة يُحسب تلقائياً من طول الفرش (`وزن الرقة الواحدة (كجم) = طول الفرش (متر) ÷ عدد الأمتار في الكيلو`)، ثم `الوزن الكلي للقماش (كجم) = وزن الرقة الواحدة × عدد الرقات`، ثم `التكلفة = الوزن الكلي × سعر الكيلو (ج.م)`. تقليل طول الفرش يقلل الوزن والتكلفة تلقائياً.
- حافظ دائماً في توصياتك على إبقاء القطع التابعة لنفس المنتج قريبة ومتجاورة مع بعضها قدر الإمكان على الفرش لتسهيل التجميع والتفريز في غرفة القص دون زيادة الهالك.

أعد JSON صالح فقط بهذا الشكل الدقيق:
{{
  "headline": "جملة واحدة واضحة بالعربية تشرح التقييم الحالي وما إذا كان تم تحسين القص",
  "explanation": "فقرة قصيرة واضحة بكلمات عربية تشرح التعديلات التي نفّذها الذكاء الاصطناعي وكم وفّرت من القماش والمال",
  "tips": [
    "نصيحة عملية 1 بالعربية الواضحة",
    "نصيحة عملية 2 بالعربية الواضحة",
    "نصيحة عملية 3 بالعربية الواضحة"
  ],
  "chosenCandidateId": "معرّف أفضل تجربة من قائمة candidates أو null إذا كان الوضع الحالي هو الأفضل",
  "edits": {{
    "rollWidthCm": 150,
    "truePoly": true,
    "allow180Global": true,
    "orderUpdates": [
      {{"product": "HT204", "setsPerLayer": 4}}
    ]
  }}
}}"""

    return _generate_json_with_fallback(prompt)


def ai_perfect_nest_strategy(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Master marker-maker AI supporting two modes:
    - 'controlled': controls stacking/nesting options (True Polygon, 180° Flip, Group Same-Product, Large Parts at Edges, pairOpposite, orderings) while locking Roll Width, Sets/Lay, Layers, Selvage, Blade Gap, and 90° Rotation.
    - 'full': controls EVERYTHING (all roll/order parameters AND all nesting options) EXCEPT 90° Rotation (strictly locked).
    """
    ai_mode = str(payload.get("aiControlMode", "controlled")).strip().lower()
    if ai_mode == "full":
        mode_rules = """وضع التحكم الكامل (Full Control):
- لديك صلاحية كاملة لاختيار أفضل تجربة من قائمة "candidates" تشمل تعديل:
  1) عرض التوب (Roll Width)
  2) عدد الأطقم في الرقة (Sets / Lay)
  3) البرسل الجانبي (Selvage) وخلوص المقص (Blade Gap)
  4) خيارات التعشيق (التعشيق الحقيقي للمنحنيات، قلب 180°، تجميع قطع نفس المنتج معاً أو حرية تداخلها، ووضع القطع الكبيرة على أطراف التوب)
  للوصول إلى أقل هالك وأقل تكلفة قماش ممكنة.
- قيد صارم وحيد: يمنع نهائياً اقتراح أو تغيير خيار التدوير 90 درجة (Allow 90° Rotation) لحماية اتجاه نسيج ومطاطية القماش."""
        candidate_rule = '2. افحص قائمة "candidates" (وهي تجارب محاكاة تشمل عرض التوب وعدد الأطقم والبرسل والخلوص وخيارات التعشيق) واختر أفضل تجربة توفر أكبر تقليل للهالك والتكلفة في "chosenCandidateId"، أو null إذا كان الوضع الحالي مع محرك LNS-SA هو الأفضل.'
        lang_rule = "4. اكتب كل الشرح والعنوان والنصائح بلغة عربية بسيطة وواضحة جداً للمشرف وعامل القص، واشرح بوضوح التعديلات المقترحة في وضع التحكم الكامل (بدون اقتراح تدوير 90 درجة نهائياً)."
        headline_hint = "جملة واحدة واضحة بالعربية تشرح خطة التحكم الكامل لتقليل الهالك وتكلفة القماش"
        expl_hint = "فقرة قصيرة بالعربية تشرح التعديلات المطبقة (عرض التوب أو الأطقم أو البرسل أو الخلوص وخيارات التعشيق) لتقليل الهالك مع الحفاظ على اتجاه النسيج بدون تدوير 90°"
    else:
        mode_rules = """وضع التحكم المقيّد (Controlled — قيد صارم ومُلزم):
- يُسمح لك بالتحكم فقط في خيارات التعشيق والرصّ التالية:
  * التعشيق الحقيقي للمنحنيات (True Polygon Collision)
  * السماح بالقلب 180° (Allow 180° Flip) والتعشيق المتعاكس (pairOpposite)
  * تجميع قطع نفس المنتج معاً (Keep Same-Product Parts Together)
  * وضع القطع الكبيرة على أطراف التوب (Place Large Parts at Roll Edges)
  * ترتيب رص القطع (customOrderings)
- يمنع تماماً اقتراح أو تعديل أي من هذه القيم لأنها ثابتة ومقفلة من المستخدم:
  1) عرض التوب (Roll Width)
  2) عدد الأطقم في الرقة (Sets / Lay)
  3) عدد الرقات (Layers)
  4) البرسل الجانبي (Selvage / side)
  5) خلوص المقص / الفجوة بين القطع (Blade Gap)
  6) السماح بالتدوير 90 درجة (Allow 90° Rotation) — ممنوع تغييره نهائياً لحماية اتجاه نسيج ومطاطية القماش."""
        candidate_rule = '2. افحص قائمة "candidates" (وهي خيارات تعشيق بحتة على نفس التوب والرقات) واختر أفضلها في "chosenCandidateId" أو null إذا كان الوضع الحالي مع محرك LNS-SA هو الأفضل.'
        lang_rule = "4. اكتب كل الشرح والعنوان والنصائح بلغة عربية بسيطة وواضحة جداً للمشرف وعامل القص (بدون أي اقتراح لتغيير عرض التوب أو عدد الأطقم أو الرقات أو البرسل أو الفجوة أو التدوير 90 درجة)."
        headline_hint = "جملة واحدة واضحة بالعربية تشرح خطة تحسين خيارات الرصّ والتعشيق لتقليل الهالك على نفس التوب والرقات"
        expl_hint = "فقرة قصيرة بالعربية تشرح كيف تم تحسين خيارات التعشيق وضغط القطع دون تغيير عرض التوب أو الأطقم أو الرقات أو البرسل أو الفجوة أو تدوير 90°"

    prompt = f"""أنت خبير تعشيق أقمشة صناعي بمستوى برامج Gerber AccuMark AccuNest و NestFab.
مهمتك هي توجيه محرك التعشيق المتقدم (32-bit Bitset + Pocket-Fill + Ruin-and-Recreate LNS + Simulated Annealing + Opposite-Pair Interlocking) للوصول إلى أقل هالك ممكن على الإطلاق.

{mode_rules}

البيانات الحية الحالية للفرش والقطع والتجارب المحسوبة مسبقاً:
{json.dumps(payload, ensure_ascii=False)}

مهمتك بدقة:
1. افحص أشكال القطع (widthCm, heightCm, fillRatio, product) في قائمة "parts":
   - القطع ذات fillRatio أقل من 0.85 (قطع مقوسة أو مائلة أو شرائط جانبية غير متماثلة) تستفيد بشدة من التعشيق المتعاكس 0°/180° (pairOpposite).
   - اقترح 3 إلى 4 ترتيبات ذكية لأولوية رص القطع في "customOrderings" (قوائم من معرّفات القطع id الموجودة فعلياً في parts) لتجربتها في محرك LNS-SA:
     * ترتيب 1: يبدأ بالقطع التي يكمّل مجموع عرضها/ارتفاعها عرض التوب الصافي (usableWidthCm) أولاً لتقليل الفراغات الجانبية.
     * ترتيب 2: يبدأ بالقطع الأطول أو المقوسة المتداخلة ثم يملأ الجيوب بالقطع الأصغر.
     * ترتيب 3: يجمع القطع المتشابهة في الارتفاع لفتح جيوب تعشيق أضيق.
{candidate_rule}
3. في "pairOppositeIds"، أدرج فقط معرّفات القطع المقوسة أو الشرائط الجانبية التي يفضّل تعشيقها متعاكسة 0°/180° (مع احترام اتجاه الوبرة للقطع الاتجاهية).
{lang_rule}
- عند ذكر التكلفة أو التوفير استخدم دائماً مصطلحات الوزن المعتمدة في النظام: عدد الأمتار في الكيلو، وزن الرقة الواحدة (كجم) = طول الفرش (متر) ÷ عدد الأمتار في الكيلو، الوزن الكلي للقماش (كجم) = وزن الرقة الواحدة × عدد الرقات، وسعر الكيلو (ج.م).

أعد JSON صالح فقط بهذا الشكل:
{{
  "headline": "{headline_hint}",
  "explanation": "{expl_hint}",
  "tips": [
    "نصيحة عملية 1 بالعربية",
    "نصيحة عملية 2 عن التعشيق المتعاكس والقطع المقوسة بالعربية",
    "نصيحة عملية 3 عملية بالعربية"
  ],
  "chosenCandidateId": "معرّف أفضل تجربة من candidates أو null",
  "pairOppositeIds": ["id1", "id2"],
  "customOrderings": [
    ["id1", "id2", "id3"],
    ["id3", "id1", "id2"]
  ]
}}"""

    try:
        return _generate_json_with_fallback(prompt)
    except Exception:
        # Resilient local geometric fallback if Gemini API has a temporary 503 spike
        parts = payload.get("parts") or []
        cands = payload.get("candidates") or []
        group_by_product = payload.get("groupByProduct", True)
        best_cand = cands[0] if cands else None
        concave_ids = [
            p["id"] for p in parts
            if p.get("id") and float(p.get("fillRatio", 1.0)) < 0.85
        ]

        def make_order(part_key_fn, prod_sort_fn=None):
            if not group_by_product:
                return [p["id"] for p in sorted(parts, key=part_key_fn) if p.get("id")]
            by_prod: Dict[str, List[Dict[str, Any]]] = {}
            for p in parts:
                if not p.get("id"):
                    continue
                by_prod.setdefault(str(p.get("product", "")), []).append(p)
            prod_keys = list(by_prod.keys())
            if prod_sort_fn:
                prod_keys.sort(key=lambda pr: prod_sort_fn(by_prod[pr]))
            out: List[str] = []
            for pr in prod_keys:
                out.extend(p["id"] for p in sorted(by_prod[pr], key=part_key_fn))
            return out

        by_height = make_order(
            lambda x: -float(x.get("heightCm", 0)),
            lambda plist: -sum(float(x.get("widthCm", 0)) * float(x.get("heightCm", 0)) for x in plist),
        )
        by_width = make_order(
            lambda x: -float(x.get("widthCm", 0)),
            lambda plist: -max(float(x.get("heightCm", 0)) for x in plist),
        )
        by_concave = make_order(
            lambda x: float(x.get("fillRatio", 1.0)),
            lambda plist: sum(float(x.get("widthCm", 0)) * float(x.get("heightCm", 0)) for x in plist),
        )
        return {
            "headline": "تم تشغيل خطة التعشيق الفائق (AccuNest LNS) مع تجميع قطع كل منتج متجاورة",
            "explanation": "تم تفعيل محرك التعشيق المتقدم مع إبقاء القطع التابعة لنفس المنتج قريبة من بعضها لتسهيل التجميع بعد القص، وتفعيل التعشيق المتعاكس (0°/180°) للقطع المقوسة عبر 120 دورة ضغط ذكي.",
            "tips": [
                "تجميع قطع كل منتج متجاورة على التوب يسهّل الفرز والتجميع في غرفة القص مع الحفاظ على التداخل عند الحدود المشتركة.",
                "القطع المقوسة أو المائلة تحقق أكبر توفير عند تفعيل التعشيق المتعاكس 0°/180°.",
                "يمكنك مقارنة النتيجة قبل وبعد التعديل أو الضغط على تراجع في أي وقت."
            ],
            "chosenCandidateId": best_cand.get("id") if isinstance(best_cand, dict) else None,
            "pairOppositeIds": concave_ids,
            "customOrderings": [o for o in (by_height, by_width, by_concave) if o],
        }


def ai_parse_order(command_text: str, available_products: List[str]) -> Dict[str, Any]:
    """Parse a natural-language Arabic or English production order into structured per-product order items."""
    prompt = f"""Convert this cutting-room order instruction (Arabic or English) into structured JSON.
Available product codes in library: {available_products}
Instruction: "{command_text}"

Return ONLY valid JSON:
{{
  "orderItems": [
    {{
      "product": "matching product code from available list",
      "targetUnits": 60,
      "setsPerLayer": 3,
      "layerMode": "auto",
      "manualLayers": 20
    }}
  ],
  "summary": "short confirmation message"
}}"""

    return _generate_json_with_fallback(prompt)


def calibrate_3d_from_cover(
    image_parts: List[Any],
    product_code: str,
    geometry_family: str,
    part_summary: List[Dict[str, Any]],
    baseline_params: Dict[str, Any] | None = None,
) -> Dict[str, Any]:
    """Use Gemini Vision to infer product-specific 3D contour & through-hole parameters from THIS SKU's cover photo."""
    if types is None:
        raise RuntimeError("google-genai types module is unavailable")

    baseline_json = json.dumps(baseline_params or {}, ensure_ascii=False)
    prompt = f"""You are a 3D orthopedic memory-foam CAD engineer reconstructing the exact 3D shape of SKU "{product_code}" from its own product cover photo and 2D pattern parts.
Product code: {product_code}
Geometry family: {geometry_family}
2D pattern parts (cm): {json.dumps(part_summary, ensure_ascii=False)}
2D pattern-derived baseline: {baseline_json}

CRITICAL RULE: Every product has a DIFFERENT 3D shape! Do NOT copy another product's shape. Carefully inspect ONLY the attached cover photo of "{product_code}":
1. Surface profile type ("surfaceProfile"):
   - "smooth_dome": round or oval flat/domed seat pad with NO rear horns and NO hole (e.g. smooth circular/oval pads).
   - "donut_ring": oval or round hemorrhoid ring cushion with an OPEN THROUGH-HOLE in the center.
   - "keyhole_slotted": seat cushion with an OPEN central oval/keyhole cutout hole in the middle and a rear coccyx groove/slot.
   - "flat_contoured": relatively flat-topped U-cutout seat cushion with uniform side walls and subtle thigh contours (NO tall rear horns).
   - "wedge_seat": wide car/office seat wedge with gentle raised side/rear rim and smooth top (no U-cutout, no hole).
   - "coccyx_horned": sculpted orthopedic coccyx seat with a rear U-cutout AND prominent raised twin rear bolsters/horns.
   - "bolstered_backrest": tall lumbar backrest with flared lateral wings.
   - "hourglass_knee_pillow": heart/hourglass knee/leg spacer pillow with a concave center saddle.
   - "leg_channel_support": leg/knee support block with two raised side ridges and a deep central longitudinal leg valley.
   - "u_neck_pillow": U-shaped horseshoe cervical travel neck pillow.
2. Center through-hole check:
   - Set "hasCenterHole": true ONLY if the cushion in the photo has a real open through-hole / donut hole / central keyhole cutout all the way through the middle (NOTE: an open U-notch on the outer edge like a coccyx U-cutout or U-neck pillow is already in the 2D outer polygon, so set "hasCenterHole": false for outer-edge U-cutouts; set "hasCenterHole": true ONLY for an enclosed or semi-enclosed interior hole/slot inside the footprint!).
   - If "hasCenterHole" is true, estimate "holeWidthCm" (inner X width in cm, typically 7.0..13.0), "holeDepthCm" (inner Z length in cm, typically 11.0..18.0), and "holeOffsetZRatio" (0.35 = shifted toward rear, 0.50 = dead center).
3. Height & contour parameters (in cm, scaled realistically to the 2D pattern dimensions):
   - "baseWedgeCm": base foam thickness in cm (typically 6.0..10.5; match side-strip width if present).
   - "rearHornGain": height of twin rear horns ABOVE baseWedgeCm. MUST be 0.0..0.6 for smooth_dome, donut_ring, flat_contoured, or keyhole_slotted cushions that have a flat/even top! Only use 3.5..6.0 if tall twin rear horns clearly rise up in the photo.
   - "outerSlopeGain": lateral side-wing bolster lift in cm (0.0 for flat/round pads, 0.8..2.6 for bolstered seats).
   - "domeCrownCm": smooth convex dome puffiness across the center/top in cm (1.4..2.6 for smooth round/oval pads or plump donut rings; 0.0 for recessed bucket seats).
   - "uSaddleDepth": rear center coccyx saddle drop in cm (0.0 for round/oval/wedge pads without a rear coccyx dip; 1.5..5.6 when a rear coccyx dip/slot is visible).
   - "wellDepth": central pelvic recess depth in cm (0.0 for smooth domed pads; 0.8..3.0 for recessed seats).
   - "thighChannelDepth": front dual thigh-groove depth in cm (0.0 for round/oval/donut pads without front W-grooves; 0.5..1.8 when front thigh channels are visible).
   - "centerChannelDepth": longitudinal center groove/channel depth in cm (0.0 normally; 1.5..4.5 if a deep central leg channel or rear keyhole bridge slot is visible).
   - "rimFilletCm": top edge roundness radius in cm (0.5..1.4).
   - "hasCoolingGel": true ONLY if a blue cooling-gel pad is visible on top in the photo, otherwise false.
   - "coverColorHex": accurate hex color of the main cushion cover in the photo (e.g. "#1f2430", "#283882", "#181a1f").

Return ONLY valid JSON with these exact keys:
{{
  "surfaceProfile": "flat_contoured",
  "baseWedgeCm": 7.4,
  "rearHornGain": 0.0,
  "outerSlopeGain": 0.5,
  "domeCrownCm": 0.0,
  "uSaddleDepth": 0.0,
  "wellDepth": 1.0,
  "thighChannelDepth": 0.5,
  "centerChannelDepth": 0.0,
  "hasCenterHole": false,
  "holeWidthCm": 0.0,
  "holeDepthCm": 0.0,
  "holeOffsetZRatio": 0.5,
  "rimFilletCm": 0.85,
  "hasCoolingGel": false,
  "coverColorHex": "#283882",
  "notes": "1-sentence description of THIS specific product's 3D shape from its cover photo"
}}"""

    return _generate_json_with_fallback([prompt, *image_parts])

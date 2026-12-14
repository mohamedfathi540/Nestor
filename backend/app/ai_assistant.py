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

    resp = client.models.generate_content(
        model=MODEL_NAME,
        contents=[
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type or "image/jpeg"),
            prompt,
        ],
        config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    return json.loads(resp.text)


def ai_advise_waste(nesting_summary: Dict[str, Any]) -> Dict[str, Any]:
    """Analyze current nesting layout, choose concrete waste-reducing edits, and explain them in clear Arabic words."""
    client = _client()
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
- استخدم لغة غرفة القص اليومية البسيطة: عرض التوب (سم)، عدد الأطقم في الرقة، عدد الرقات، طول الفرش (متر)، نسبة الهالك، نسبة الاستفادة، ج.م.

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

    resp = client.models.generate_content(
        model=MODEL_NAME,
        contents=prompt,
        config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    return json.loads(resp.text)


def ai_parse_order(command_text: str, available_products: List[str]) -> Dict[str, Any]:
    """Parse a natural-language Arabic or English production order into structured per-product order items."""
    client = _client()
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

    resp = client.models.generate_content(
        model=MODEL_NAME,
        contents=prompt,
        config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    return json.loads(resp.text)

"""Caption suggestions only. Keep the source text and number strings intact."""
import re


RULES = (
    (r'^자작을(?=\s*정돈(?:해|하여)\s*주시)', '좌석을'),
    (r'위원회를\s*개회(?=하겠습니다)', '위원회를 개의'),
    (r'우리\s+위원의(?=\s+소집에\s+관)', '우리 위원회'),
    (r'(\d+\s*차\s*정례)에(?=\s*관련\s*[가-힣]+위원회)', r'\1회'),
    (r'근본\s+회기의(?=\s+위원님들께서\s+심사)', '금번 회기에'),
    (r'회의\s+진행\s+중에(?=\s+앞서)', '회의 진행에'),
    (r'(?<!\w)(안건|의안|조례안)\s+\1(?=과\s+일정)', r'\1'),
    (r'조례안에(?=\s+개정\s*취지)', '조례안의'),
    (r'(?<!\w)정의(?=\s+요청을\s+(?:좀\s+)?드리)', '정회'),
    (r'(?<!\w)정의(?=\s+시간은\s+알아서\s+마치)', '정회'),
    (r'거점\s*배수출(?=\s*시설)', '거점 배출'),
    (r'닌미(?=\s*현상)', '님비'),
    (r'조례\s+계정(?=에\s+담아)', '조례 개정'),
)


def suggest(text):
    result = text
    for pattern, replacement in RULES:
        result = re.sub(pattern, replacement, result)
    if re.findall(r'\d+', text) != re.findall(r'\d+', result):
        return text
    return result

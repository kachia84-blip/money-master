"""GitHub Actions용: PC 없이 갱신. Gemini API(키는 환경변수 GEMINI_API_KEY)로 뉴스 후보를 고르고 해설을 쓴다. push는 워크플로가 한다."""
import json, os, re, sys, time, urllib.request, urllib.error
import daily_update as du
from pathlib import Path
du.LOG = Path(__file__).parent / "data" / "last_run.log"  # 서버 실행 기록(저장소에 커밋되어 원인 확인 가능)
import socket; socket.setdefaulttimeout(30)

KEY = os.environ.get("GEMINI_API_KEY", "")
MODEL = os.environ.get("GEMINI_MODEL", "gemini-flash-latest")
# 2.x 모델은 새 사용자에게 404라 뺌(2026-10-31 로그). 같은 모델이 겹치면 한 번만 시도
MODELS = list(dict.fromkeys([MODEL, "gemini-3.7-flash", "gemini-flash-lite-latest", "gemini-3.5-flash"]))

# (2026-12-29) 한도가 찬 모델을 묶음마다 다시 불러 실패가 24번씩 쌓였다 → 이번 회차에서는 다시 부르지 않는다
BLOCKED, HITS = set(), {}

def on_429(model, detail):
    """(기다렸다 다시 부를 초 또는 None, 기록에 남길 말). 하루 한도거나 연달아 두 번 걸리면 이번 회차에서 뺀다."""
    ids = re.findall(r'"quotaId":\s*"([^"]+)"', detail)
    value = re.search(r'"quotaValue":\s*"(\d+)"', detail)
    delay = re.search(r'"retryDelay":\s*"(\d+)', detail)
    HITS[model] = HITS.get(model, 0) + 1
    daily = any("PerDay" in x for x in ids)
    if daily or HITS[model] >= 2: BLOCKED.add(model)
    note = ("하루 한도" if daily else "한도") + " 초과 " + (", ".join(ids) or detail.replace(chr(10), " ")[:160]) + (f" 값={value[1]}" if value else "")
    if model in BLOCKED: return None, note + " → 이번 회차에서 뺌"
    return min(60, max(5, int(delay[1]) + 1 if delay else 25)), note

TURN = int(time.time() // 3600)  # 회차마다 시작 모델도 달라지게

def usable(n):
    """n번째 요청이 부를 순서. 네 모델이 골고루 쓰이도록 시작하는 모델을 하나씩 돌린다(2026-12-29 사용자 요청)."""
    k = (TURN + n) % len(MODELS)
    return [m for m in MODELS[k:] + MODELS[:k] if m not in BLOCKED]

def api_pick(n, chunk):
    cands = [{"idx": i, **{k: c[k] for k in ("title", "source", "date", "snippet")}} for i, c in enumerate(chunk)]
    prompt = du.prompt_for(n, chunk)
    prompt = (prompt.replace(f"data/cand_{n}.json에는", "아래 후보 JSON에는").replace(f"data/pick_{n}.json에 JSON 배열로 써라", "JSON 배열만 출력하라(설명·코드펜스 없이)")
              .replace("파일 도구와 웹 검색만 쓰고 read_url·셸 금지.", "웹 검색을 쓸 수 있다.").replace("파일 도구만 쓰고 read_url·셸 금지.", "").replace("끝나면 한 줄 보고.", "")
              + "\n\n후보 JSON:\n" + json.dumps(cands, ensure_ascii=False))
    prompt = prompt.replace("웹 검색을 쓸 수 있다.", "웹 검색은 못 한다. 후보의 snippet과 네가 확실히 아는 범위에서만 쓰고, 수치·일정이 불확실하면 지어내지 말고 '확인 필요'라고 써라.").replace("웹 검색으로 수치를 확인하고 확인 안 되면", "확인 안 되는 수치는")
    for model in usable(n):  # 한도(429)에 걸리면 다음 모델로
        body = json.dumps({"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"temperature": 0.4}}).encode()
        for attempt in range(2):
            try:
                req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent", body,
                                             {"Content-Type": "application/json", "x-goog-api-key": KEY})
                r = json.load(urllib.request.urlopen(req, timeout=300))
                text = "".join(p.get("text", "") for p in r["candidates"][0]["content"]["parts"])
                out = json.loads(text[text.index("["): text.rindex("]") + 1])
                HITS.pop(model, None)
                du.log(f"chunk {n} 성공 모델={model} {len(out)}개"); return out
            except urllib.error.HTTPError as e:
                detail = e.read().decode("utf-8", "replace")
                if e.code == 429:
                    wait, note = on_429(model, detail)
                    du.log(f"chunk {n} {model} HTTP 429: {note}")
                    if wait is None: break
                    time.sleep(wait); continue
                detail = detail.replace(chr(10), " ")[:220]
                du.log(f"chunk {n} {model} HTTP {e.code}: {detail}")
                if e.code in (400, 403, 404): break  # 모델/권한 문제 → 다음 모델
                if e.code == 503: break  # 모델이 바쁨 → 재시도 없이 다음 모델
                time.sleep(25)
            except Exception as e:
                du.log(f"chunk {n} {model} 실패: {repr(e)[:150]}")
                if "timed out" in repr(e): break  # 5분을 기다렸으니 같은 모델을 또 부르지 않는다
                time.sleep(10)
    return []

def api_synth(prompt, valid=None):
    # (2026-12-14) 503·429는 잠깐 뒤 다시 되는 경우가 많다 → 같은 모델을 한 번 더. 형식이 틀린 답(ids 없음 등)도 다음 모델로 넘긴다
    for model in usable(5):  # 묶음 0~4 다음 차례
        body = json.dumps({"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"temperature": 0.7}}).encode()
        for attempt in range(2):
            try:
                req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent", body,
                                             {"Content-Type": "application/json", "x-goog-api-key": KEY})
                r = json.load(urllib.request.urlopen(req, timeout=300))
                text = "".join(p.get("text", "") for p in r["candidates"][0]["content"]["parts"])
                out = json.loads(text[text.index("{"): text.rindex("}") + 1])
                if valid is None or valid(out):
                    HITS.pop(model, None)
                    du.log(f"연결고리 성공 모델={model}"); return out
                du.log(f"연결고리 {model} 형식 불량(쓸 수 있는 항목 없음)"); break
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    wait, note = on_429(model, e.read().decode("utf-8", "replace"))
                    du.log(f"연결고리 {model} 실패: HTTP 429: {note}")
                    if wait is None: break
                    time.sleep(wait); continue
                du.log(f"연결고리 {model} 실패: HTTP {e.code}")
                if e.code == 503 and attempt == 0: time.sleep(40); continue
                break
            except Exception as e:
                du.log(f"연결고리 {model} 실패: {repr(e)[:120]}"); break
    return None

if __name__ == "__main__":
    if not KEY:
        du.log("GEMINI_API_KEY 환경변수가 비어 있음(비밀값 이름/등록 확인 필요)"); print("GEMINI_API_KEY 없음"); sys.exit(0)
    du.log(f"서버 실행 시작 모델={MODEL}")
    try:
        du.run(api_pick, workers=1, synth=api_synth)
    except Exception as e:
        du.log("오류: " + repr(e)[:300])

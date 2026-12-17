#!/usr/bin/env python3
"""問い生成（requirements F-4, reference/spec.md）の S0〜S11 を実行する。

  S0  読み込み（prototype/data/seed.js の原記録 → record）
  S0m マスク（手元だけ。名簿 scripts/qgen/roster_<person>.json）      確認⓪
  S1  ライフヒストリー知識グラフ                                     確認①
  S2  パーソナル情報・S3 アセスメント4シート（時期ごと）              確認②
  S4  本人の意思 ⇄ S5 ギャップ（ギャップから1回見直す）              確認③
  S6  阻害要因 → S7 将来の見通し → S8 課題の整理と優先度
  S9〜S11 問い①②③ と、答えの混入の検査                             確認④

定義の正本は reference/schemas/*.json。各エージェントには正本の JSON をそのまま渡す。

使い方（.venv に anthropic を入れて、ANTHROPIC_API_KEY を設定しておく）:
  .venv/bin/python scripts/generate_questions.py --until S0m          # マスクだけ。結果を見て確認⓪
  .venv/bin/python scripts/generate_questions.py --approve 0,1,3     # 確認点を通して最後まで

確認点 ⓪①③ は既定で止まる（logic.json の reviews）。--approve で通した確認点は、
status.json と prototype/data/qgen.js に「人が確かめずに進めた」と記録する。

出力:
  runs/<run_id>/private/mask_table.json   置換表（手元だけ。prototype には書き出さない）
  runs/<run_id>/states/<state>.json       エージェントの出力（書き換えない）
  runs/<run_id>/trace/<state>.jsonl       呼び出しの記録（マスク後の文だけ）
  runs/<run_id>/status.json               各ステートの状態と検査の結果
  prototype/data/qgen.js                  試作が読む結果（マスク後の文だけ）
"""
import argparse
import datetime
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REF = ROOT / "reference" / "schemas"
SEED = ROOT / "prototype" / "data" / "seed.js"
OUT_JS = ROOT / "prototype" / "data" / "qgen.js"
MODEL = "claude-opus-5-5"
MAX_FIX = 2  # logic.json checks: format / reference errors are sent back at most twice

SCHEMAS = {name: json.loads((REF / f"{name}.json").read_text(encoding="utf-8"))
           for name in ("logic", "masking", "lhkg", "personal", "sheets", "questions")}


def now():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


# ---------------------------------------------------------------- S0 / S0m

def load_seed():
    text = SEED.read_text(encoding="utf-8")
    return json.loads(text[text.index("{"):text.rindex("}") + 1])


def period_of(year, periods):
    for p in periods:
        if p["start_year"] <= year <= p["end_year"]:
            return p["id"]
    return None


class Masker:
    """名簿と規則で置き換える（masking.json）。置換表は手元だけで使う。"""

    def __init__(self, roster):
        self.rules = []  # (regex, placeholder, original)
        for p in roster["people"]:
            n = re.escape(p["name"])
            ph = p["placeholder"]
            if p.get("context_only"):
                # 1文字の姓は、「医師・森」のような記録者の欄か、敬称・役割の前にあるときだけ置き換える
                self.rules.append((re.compile(rf"(?<=・){n}|{n}(?=医師|先生|さん|様)"), ph, p["name"]))
            else:
                self.rules.append((re.compile(n), ph, p["name"]))
        for o in roster["organizations"]:
            self.rules.append((re.compile(re.escape(o["name"])), o["placeholder"], o["name"]))
        self.table = {}

    def mask(self, s):
        for rx, ph, orig in self.rules:
            if rx.search(s):
                self.table[ph] = orig
                s = rx.sub(ph, s)
        return s

    def residue(self, s):
        """マスク後の文に残った名簿の語・規則の候補（checks: masking）。"""
        found = []
        for rx, _ph, orig in self.rules:
            if rx.search(s):
                found.append(orig)
        # 規則による候補: 敬称の前の漢字2〜4字（お母さん等を除く）
        for m in re.finditer(r"([一-龥]{2,4})(?:さん|くん|ちゃん|先生|様)", s):
            if m.group(1) not in ("お母", "お父", "お姉", "お兄"):
                found.append(m.group(0))
        return sorted(set(found))


def build_records(seed, periods, masker):
    recs = []
    for r in seed["raw"]:
        year = int(r["date"][:4])
        recs.append({
            "id": f"rec:daily:{r['id']}",
            "type": "record",
            "ref": f"daily:{r['id']}",
            "kind": "daily",
            "date": r["date"],
            "period": period_of(year, periods),
            "recorder": masker.mask(r["recorder"]),
            "heading": masker.mask(r["heading"]),
            "text": masker.mask(r["text"]),
            "source": "system",
        })
    return recs


# ---------------------------------------------------------------- run store

class Run:
    def __init__(self, run_id):
        self.dir = ROOT / "runs" / run_id
        self.id = run_id
        for sub in ("private", "states", "trace"):
            (self.dir / sub).mkdir(parents=True, exist_ok=True)
        sp = self.dir / "status.json"
        self.status = json.loads(sp.read_text(encoding="utf-8")) if sp.exists() else {"run_id": run_id, "model": MODEL, "states": {}, "reviews": {}}

    def save_status(self):
        (self.dir / "status.json").write_text(json.dumps(self.status, ensure_ascii=False, indent=1), encoding="utf-8")

    def write_state(self, name, data):
        (self.dir / "states" / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")

    def read_state(self, name):
        p = self.dir / "states" / f"{name}.json"
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    def trace(self, name, entry):
        with open(self.dir / "trace" / f"{name}.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")


# ---------------------------------------------------------------- id index

class Index:
    """上流のノードを id で引く（get_node）。state はそのノードを作ったステート。"""

    def __init__(self):
        self.nodes = {}
        self.state = {}

    def add(self, state, node_id, node):
        self.nodes[node_id] = node
        self.state[node_id] = state


ORDER = SCHEMAS["logic"]["state_order"]


def upstream_of(state):
    base = state.split("_")[0]
    return set(ORDER[:ORDER.index(base)])


def flatten_assessment(period, out):
    """S2・S3 の出力を assessment:<period>/<path> → answer に平らにする（sheets.json periods.item_ref）。"""
    flat = {}
    for leaf, ans in (out.get("personal") or {}).items():
        flat[f"assessment:{period}/personal.{leaf}"] = ans
    for item, ans in (out.get("behavior_check") or {}).items():
        flat[f"assessment:{period}/{item}"] = ans
    for i, row in enumerate(out.get("trait_check") or [], 1):
        if row.get("target_behavior"):
            flat[f"assessment:{period}/trait_check#{i}/target_behavior"] = row["target_behavior"]
        for dom, ans in (row.get("traits") or {}).items():
            flat[f"assessment:{period}/trait_check#{i}/{dom}"] = ans
    for i, row in enumerate(out.get("environment_check") or [], 1):
        if row.get("scene"):
            flat[f"assessment:{period}/environment_check#{i}/scene"] = row["scene"]
        for item, ans in (row.get("items") or {}).items():
            flat[f"assessment:{period}/environment_check#{i}/{item}"] = ans
    for item, ans in (out.get("strength_check") or {}).items():
        flat[f"assessment:{period}/{item}"] = ans
    return flat


# ---------------------------------------------------------------- tools

ANSWER = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["該当", "非該当", "記録なし"]},
        "value": {"type": "string"},
        "derived_from": {"type": "array", "items": {"type": "string"}},
        "note": {"type": "string"},
        "situation": {"type": "string"},
    },
    "required": ["status", "value", "derived_from"],
}


def submit_schema(state):
    obj = lambda props, req: {"type": "object", "properties": props, "required": req}
    arr = lambda item: {"type": "array", "items": item}
    s = {"type": "string"}
    sa = arr(s)
    if state == "S1":
        return obj({
            "nodes": arr(obj({"id": s, "type": s, "label": s, "mentioned_in": sa,
                              "fields": {"type": "object", "description": "type ごとの fields（lhkg.json の node_types）"}},
                             ["id", "type", "label", "mentioned_in", "fields"])),
            "edges": arr(obj({"source": s, "target": s, "type": s, "note": s}, ["source", "target", "type"])),
        }, ["nodes", "edges"])
    if state == "S2":
        return obj({"period": s, "personal": {"type": "object", "additionalProperties": ANSWER,
                                              "description": "キーは personal.json の葉の id"}}, ["period", "personal"])
    if state == "S3":
        return obj({
            "period": s,
            "behavior_check": {"type": "object", "additionalProperties": ANSWER},
            "trait_check": arr(obj({"target_behavior": ANSWER, "traits": {"type": "object", "additionalProperties": ANSWER}},
                                   ["target_behavior", "traits"])),
            "environment_check": arr(obj({"scene": ANSWER, "items": {"type": "object", "additionalProperties": ANSWER}},
                                         ["scene", "items"])),
            "strength_check": {"type": "object", "additionalProperties": ANSWER},
        }, ["period", "behavior_check", "trait_check", "environment_check", "strength_check"])
    if state.startswith("S4"):
        return obj({"wills": arr(obj({"id": s, "statement": s, "kind": {"type": "string", "enum": ["will", "preference"]},
                                      "periods": sa, "counter_readings": sa, "derived_from": sa},
                                     ["id", "statement", "kind", "periods", "counter_readings", "derived_from"]))}, ["wills"])
    if state.startswith("S5"):
        return obj({"gaps": arr(obj({"id": s, "will": s, "past_period": s, "past": s, "current": s, "description": s,
                                     "derived_from": sa}, ["id", "will", "past_period", "past", "current", "description", "derived_from"]))}, ["gaps"])
    if state == "S6":
        return obj({"obstacles": arr(obj({"id": s, "gap": s, "kind": {"type": "string", "enum": ["environment", "practice", "physical", "interpretation", "opportunity"]},
                                          "viewpoint": s, "description": s, "derived_from": sa},
                                         ["id", "gap", "kind", "viewpoint", "description", "derived_from"]))}, ["obstacles"])
    if state == "S7":
        return obj({"prospects": arr(obj({
            "id": s, "precedent": obj({"kind": {"type": "string", "enum": ["effect", "overlooked"]}, "period": s, "description": s},
                                      ["kind", "period", "description"]),
            "if": s, "then": sa, "direction": {"type": "string", "enum": ["toward", "away", "unclear"]}, "will": s,
            "derived_from": sa}, ["id", "precedent", "if", "then", "direction", "will", "derived_from"]))}, ["prospects"])
    if state == "S8":
        return obj({"issues": arr(obj({"id": s, "description": s, "urgency": {"type": "string", "enum": ["high", "middle", "low"]},
                                       "will_relevance": obj({"will": s, "reason": s}, ["will", "reason"]),
                                       "priority": {"type": "integer"}, "derived_from": sa},
                                      ["id", "description", "urgency", "will_relevance", "priority", "derived_from"]))}, ["issues"])
    if state in ("S9", "S10", "S11"):
        q = {"id": s, "type": s, "text": s, "sub_questions": sa, "derived_from": sa}
        req = ["id", "type", "text", "sub_questions", "derived_from"]
        if state != "S9":
            q["related_q1"] = s
            req.append("related_q1")
        return obj({"questions": arr(obj(q, req))}, ["questions"])
    raise ValueError(state)


def tool_defs(state):
    return [
        {"name": "get_node", "eager_input_streaming": True,
         "description": "LH-KG のノード（record を含む）、アセスメントの記載（assessment:<period>/<path>）、判断のノードを id で読む。複数の id をまとめて渡せる。",
         "input_schema": {"type": "object", "properties": {"ids": {"type": "array", "items": {"type": "string"}}}, "required": ["ids"]}},
        {"name": "search_records", "eager_input_streaming": True,
         "description": "マスク後の record を全文検索する。query は空白区切りの語（どれかを含む記録を返す）。period で時期を絞れる。",
         "input_schema": {"type": "object", "properties": {"query": {"type": "string"}, "period": {"type": "string"}}, "required": ["query"]}},
        {"name": "submit", "eager_input_streaming": True,
         "description": "このステートの出力を出す。受け取った側で形式と参照を検査し、誤りがあれば問題の一覧を返すので直して出し直す。",
         "input_schema": submit_schema(state)},
    ]


# ---------------------------------------------------------------- checks

def check_refs(ids, allowed_states, index, where):
    errs = []
    if not ids:
        errs.append(f"{where}: derived_from / mentioned_in が空です（1件以上必須）")
    for i in ids or []:
        if i not in index.nodes:
            errs.append(f"{where}: id「{i}」は存在しません")
        elif index.state[i] not in allowed_states:
            errs.append(f"{where}: id「{i}」は上流のステートの出力ではありません（{index.state[i]}）")
    return errs


def validate(state, out, ctx):
    """format と reference の検査（logic.json checks）。誤りの一覧を返す。"""
    errs = []
    idx = ctx["index"]
    up = upstream_of(state)
    lh = SCHEMAS["lhkg"]
    if state == "S1":
        types = {t["id"] for t in lh["node_types"]} - {"record"}
        edge_types = {e["id"] for e in lh["edge_types"]}
        ids = set()
        for n in out.get("nodes", []):
            nid = n.get("id", "")
            if n.get("type") not in types:
                errs.append(f"ノード {nid}: type「{n.get('type')}」は node_types にありません")
            pre = next((t["id_prefix"] for t in lh["node_types"] if t["id"] == n.get("type")), None)
            if pre and not nid.startswith(pre):
                errs.append(f"ノード {nid}: id は「{pre}」で始めてください")
            if nid in ids or idx.state.get(nid) == "S1":
                errs.append(f"ノード {nid}: id が重複しています（前の時期で作ったノードは作り直さず、エッジで指してください）")
            ids.add(nid)
            errs += check_refs(n.get("mentioned_in"), {"S0"}, idx, f"ノード {nid}")
        known = ids | {k for k, v in idx.state.items() if v in ("S0", "S1")}
        for e in out.get("edges", []):
            if e.get("type") not in edge_types:
                errs.append(f"エッジ {e}: type はedge_types から選んでください")
            for end in ("source", "target"):
                if e.get(end) not in known:
                    errs.append(f"エッジ {e.get('source')}→{e.get('target')}: {end}「{e.get(end)}」が存在しません")
        return errs
    if state in ("S2", "S3"):
        period = ctx["period"]
        if out.get("period") != period:
            errs.append(f"period は「{period}」にしてください")
        flat = flatten_assessment(period, out)
        if state == "S2":
            missing = [l for l in ctx["leaves"] if l not in (out.get("personal") or {})]
            if missing:
                errs.append(f"personal.json の葉がすべて必要です。欠けている葉: {', '.join(missing[:30])}{' ほか' if len(missing) > 30 else ''}")
        else:
            items = [i["id"] for i in next(s for s in SCHEMAS["sheets"]["sheets"] if s["id"] == "behavior_check")["items"]]
            missing = [i for i in items if i not in (out.get("behavior_check") or {})]
            if missing:
                errs.append(f"behavior_check の項目がすべて必要です。欠けている項目: {', '.join(missing)}")
        for path, ans in flat.items():
            if not isinstance(ans, dict) or ans.get("status") not in ("該当", "非該当", "記録なし"):
                errs.append(f"{path}: status は 該当 / 非該当 / 記録なし のどれかです")
                continue
            if ans["status"] != "記録なし":
                errs += check_refs(ans.get("derived_from"), {"S1", "S0"} if state == "S2" else {"S1", "S0", "S2"}, idx, path)
        return errs
    key = {"S4": "wills", "S5": "gaps", "S6": "obstacles", "S7": "prospects", "S8": "issues"}.get(state.split("_")[0])
    pre = {"S4": "will-", "S5": "gap-", "S6": "obs-", "S7": "pro-", "S8": "iss-"}.get(state.split("_")[0])
    if key:
        ids = set()
        for n in out.get(key, []):
            nid = n.get("id", "")
            if not nid.startswith(pre):
                errs.append(f"{nid}: id は「{pre}」で始めてください")
            if nid in ids:
                errs.append(f"{nid}: id が重複しています")
            ids.add(nid)
            allowed = up | ({"S5"} if state == "S4_review" else set())
            # 判断のノードはアセスメントの記載を assessment:... で、LH-KG はノード id で指す
            errs += check_refs(n.get("derived_from"), allowed | {"S0"}, idx, nid)
            if key == "wills" and n.get("kind") == "will" and len(set(n.get("periods") or [])) < 2:
                errs.append(f"{nid}: kind が will のときは periods を2つ以上にしてください（1つなら preference）")
            for fld in ("will", "gap"):
                if fld in n and n[fld] not in idx.nodes:
                    errs.append(f"{nid}: {fld}「{n[fld]}」は存在しません")
            if key == "issues" and n.get("will_relevance", {}).get("will") not in idx.nodes:
                errs.append(f"{nid}: will_relevance.will が存在しません")
            if key == "wills" and state == "S4" and any(i.startswith("assessment:") for i in n.get("derived_from") or []):
                errs.append(f"{nid}: 本人の意思（S4）はアセスメントを使わず LH-KG から推定してください")
        return errs
    if state in ("S9", "S10", "S11"):
        qt = {"S9": "q1_always", "S10": "q2_awareness", "S11": "q3_future"}[state]
        cnt = SCHEMAS["questions"]["count"][qt]
        qs = out.get("questions", [])
        if len(qs) != cnt:
            errs.append(f"主の問いは {cnt} 件にしてください（今は {len(qs)} 件）")
        basis = {"S9": ("will-",), "S10": ("gap-", "obs-"), "S11": ("pro-", "iss-")}[state]
        for q in qs:
            qid = q.get("id", "")
            if q.get("type") != qt:
                errs.append(f"{qid}: type は {qt} にしてください")
            errs += check_refs(q.get("derived_from"), up, idx, qid)
            if not any(str(i).startswith(basis) for i in q.get("derived_from") or []):
                errs.append(f"{qid}: derived_from に {' / '.join(basis)} のノードを含めてください（basis_nodes）")
            if state != "S9" and (q.get("related_q1") not in idx.nodes or not str(q.get("related_q1")).startswith("q1-")):
                errs.append(f"{qid}: related_q1 は実在する問い①の id にしてください")
        return errs
    return errs


def reaches_record(node_id, index, seen=None):
    """問いから record まで derived_from → mentioned_in をたどれるか（checks: chain）。"""
    seen = seen or set()
    if node_id in seen:
        return False
    seen.add(node_id)
    n = index.nodes.get(node_id)
    if n is None:
        return False
    if n.get("type") == "record":
        return True
    refs = n.get("mentioned_in") or n.get("derived_from") or []
    return any(reaches_record(r, index, seen) for r in refs)


# ---------------------------------------------------------------- prompts

COMMON = """あなたは、障害のある人の支援者が考え続けるための問いを作る流れ（問い生成）の一つのステートを担うエージェントです。
守ること:
- 記録に書かれていることだけを根拠にする。支援者の知識や一般論で補わない。根拠の無い推測をしない。
- 隣り合う記述を因果として読まない。本人の気持ちや意思を確定しない（出すものはすべて推定の候補）。
- 本人の言葉・表出は言い換えない。
- 文はすべてマスク後のもの。置換語（［母］［職員A］［施設A］など）はそのまま使い、元の名前を推測しない。
- 根拠は引用文ではなく ID で持つ（derived_from / mentioned_in）。上流のステートの出力だけを指す。
- 必要な原文は get_node と search_records で取りに行く。出力は submit で一度に出す。問題の一覧が返ったら直して出し直す。
- 日本語で書く。"""

STATE_GUIDE = {
    "S1": "S1 ライフヒストリー知識グラフ（記録は時期ごとに分けて渡す）: 渡された時期の記録からノードとエッジを作る。前の時期で作ったノード（主に人・場所）は作り直さず、その id をエッジで指す。id は種類の接頭辞のあとに時期を入れて重ならないようにする（例 ev-P2-03）。記録に書かれていることだけをノードにする。同じ出来事を指す記録は1つの event にまとめ、mentioned_in で全部の記録につなぐ。記録者によって解釈が違うときはどちらかに決めず interpretation を別々に作る。本人の言葉は言い換えず expression の fields.quote に残す。causes は記録に因果が書かれているときだけ張る。record ノードは作らない（既にある rec:... を mentioned_in とエッジで指す）。",
    "S2": "S2 パーソナル情報（時期 {period}）: personal.json の葉ごとに、この時期の回答を LH-KG のノードを根拠に書く。根拠が無い葉は status を 記録なし にし value は空文字にする。すべての葉を出す（変わりにくいものも時期ごとに書く）。過去の時期では「現在の本人」の記述を使わない。",
    "S3": "S3 アセスメント4シート（時期 {period}）: sheets.json の4シートを、この時期の LH-KG と S2 を根拠に書く。behavior_check はすべての項目を出す。trait_check・environment_check は記録に表れた行動・場面の分だけ（0件でもよい）。特性確認シートの支援のアイデアは書かない。根拠が無い項目は 記録なし。過去の時期では「現在の本人」の記述を使わない。",
    "S4": "S4 本人の意思: アセスメントは使わず、LH-KG（expression・event・interpretation が中心）から直接推定する。時期をまたいで（2つ以上の時期に）表れる意思（kind: will）と一時的な選好（kind: preference）を分ける。別の読み方（counter_readings）を必ず1つ以上残す。これは推定の候補であり、本人の意思を確定するものではない。",
    "S4_review": "S4 本人の意思の見直し: S5 で見つかったギャップを読み、意思の推定を1回だけ見直す（logic_k_graph の 3 → 1）。id は変えずに直し、必要なら追加・削除する。アセスメントはギャップを読むためだけに使い、意思の根拠（derived_from）は LH-KG のノードにする。",
    "S5": "S5 現状と意向のギャップ: 現在（current）と過去の時期のアセスメントの差分を、意思に照らして取り出す。差分が無くても、意思と現在の支援が合っていないものは gap にする。derived_from には will と、比べた2つの時期のアセスメントの記載（両方）を入れる。",
    "S6": "S6 阻害要因: ギャップの背景を、環境（environment）・支援の実践（practice）・身体の不調（physical）・解釈のずれ（interpretation）・機会の欠如（opportunity）に分け、誰の見方に偏っているか（viewpoint）を書く。環境確認・特性確認シートを中心に読む。次の視点も確かめる: 本人が強いられている苦労と、本人の希望の中にある苦労を先回りして奪っていないか（二つの苦労）／体験の機会が時期によってどう変わったか／寝る・食べる・風呂の時刻や順番をだれの都合で決めているか。",
    "S7": "S7 将来の見通し: 支援の効果（effect）と、見逃されて生活が困難になったこと（overlooked）を過去の時期から先例として取り出し、現在の状況がこのまま進んだ場合を What-if で書く。then は断定せず可能性として書く。意思に近づくか（toward）遠ざかるか（away）分からないか（unclear）を書く。",
    "S8": "S8 課題の整理と優先度: ギャップ・阻害要因・将来の見通しを課題にまとめ、喫緊性（身体・安全・生活の場を失うおそれ）と本人の意思との結び付きで優先度（1からの順位）を付ける。支援方法は書かない。",
    "S9": "S9 問い①（常に考える必要のある問い）: 本人の意思（kind が will のもの）に基づき、現状で常に考え続ける必要のあることを問いにする。抽象度を高くし、具体的な場面や支援方法に寄せない。counter_readings を副次的な問いに活かしてよい。id は q1-1 から。支援方法や答えを書かない。",
    "S10": "S10 問い②（気づきを与える問い）: ギャップと阻害要因から、別の視点で問いを立てる。比較の中心は現在とし、過去は比べる相手として使う。obstacle の viewpoint とは別の視点から問う。id は q2-1 から。related_q1 に結び付く問い①の id を書く。支援方法や答えを書かない。",
    "S11": "S11 問い③（将来の可能性を考える問い）: 将来の見通しと課題から What-if の問いを立てる。起こりうることは断定せず可能性として書き、意思に近づく方向と遠ざかる方向の両方を扱う。課題の priority の順に並べる。id は q3-1 から。related_q1 に結び付く問い①の id を書く。支援方法や答えを書かない。",
}

SCHEMA_FOR = {
    "S1": ["lhkg"], "S2": ["personal", "sheets"], "S3": ["sheets"],
    "S4": ["logic"], "S4_review": ["logic"], "S5": ["logic", "sheets"], "S6": ["logic", "sheets"],
    "S7": ["logic"], "S8": ["logic"], "S9": ["questions"], "S10": ["questions"], "S11": ["questions"],
}


def system_prompt(state, periods):
    defs = "\n\n".join(f"### {n}.json（正本）\n{json.dumps(SCHEMAS[n], ensure_ascii=False)}" for n in SCHEMA_FOR[state])
    return (f"{COMMON}\n\n## このステート\n{STATE_GUIDE[state]}\n\n## 時期の区切り（人が決めたもの）\n"
            f"{json.dumps(periods, ensure_ascii=False)}\n\n## 定義\n{defs}")


# ---------------------------------------------------------------- agent loop

class Agent:
    def __init__(self, client, run, masker, index, records):
        self.client = client
        self.run = run
        self.masker = masker
        self.index = index
        self.records = records

    def guard(self, payload):
        """外部に送る文に名簿の語が残っていないか（checks: masking）。残っていれば送らない。"""
        res = self.masker.residue(payload)
        if res:
            raise SystemExit(f"マスクの残りがあるため送信を止めました: {res}")

    def tool(self, name, args):
        if name == "get_node":
            return json.dumps({i: self.index.nodes.get(i, "存在しない id") for i in args.get("ids", [])[:40]}, ensure_ascii=False)
        if name == "search_records":
            terms = [t for t in str(args.get("query", "")).split() if t]
            per = args.get("period")
            hits = [r for r in self.records if (not per or r["period"] == per) and any(t in r["text"] or t in r["recorder"] for t in terms)]
            return json.dumps([{k: r[k] for k in ("id", "date", "period", "recorder", "text")} for r in hits[:20]], ensure_ascii=False)
        return f"不明な道具: {name}"

    def run_state(self, state, user_text, ctx, periods, label=None):
        label = label or state
        system = system_prompt(state, periods)
        messages = [{"role": "user", "content": user_text}]
        fixes = 0
        errs = []
        while True:
            self.guard(system + json.dumps(messages, ensure_ascii=False))
            with self.client.beta.messages.stream(
                model=MODEL,
                max_tokens=128000,
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
                thinking={"type": "adaptive"},
                output_config={"effort": "high"},
                cache_control={"type": "ephemeral"},
                system=system,
                tools=tool_defs(state),
                messages=messages,
            ) as stream:
                resp = stream.get_final_message()
            u = resp.usage
            self.run.trace(label, {"at": now(), "request_id": getattr(resp, "_request_id", None), "model": resp.model,
                                   "stop_reason": resp.stop_reason, "input_tokens": u.input_tokens, "output_tokens": u.output_tokens,
                                   "cache_read": getattr(u, "cache_read_input_tokens", None), "cache_write": getattr(u, "cache_creation_input_tokens", None),
                                   "messages_tail": messages[-1] if len(messages) > 1 else {"role": "user", "content": user_text[:2000]},
                                   "response": [b.to_dict() for b in resp.content if b.type in ("text", "tool_use")]})
            print(f"  {label}: stop={resp.stop_reason} in={u.input_tokens} out={u.output_tokens}", flush=True)
            if resp.stop_reason == "refusal":
                raise SystemExit(f"{label}: モデルが応答を断りました（{getattr(resp, 'stop_details', None)}）")
            if resp.stop_reason == "max_tokens":
                raise SystemExit(f"{label}: 出力が max_tokens で切れました")
            messages.append({"role": "assistant", "content": [b.to_dict() for b in resp.content]})
            uses = [b for b in resp.content if b.type == "tool_use"]
            if not uses:
                messages.append({"role": "user", "content": "出力は submit で出してください。"})
                continue
            results = []
            done = None
            for b in uses:
                args = b.input if isinstance(b.input, dict) else {}
                if b.name == "submit":
                    errs = validate(state, args, ctx)
                    if errs and fixes < MAX_FIX:
                        fixes += 1
                        results.append({"type": "tool_result", "tool_use_id": b.id, "is_error": True,
                                        "content": "次の問題を直して submit し直してください:\n- " + "\n- ".join(errs[:60])})
                    else:
                        done = args
                        results.append({"type": "tool_result", "tool_use_id": b.id, "content": "受け取りました。"})
                else:
                    results.append({"type": "tool_result", "tool_use_id": b.id, "content": self.tool(b.name, args)})
            messages.append({"role": "user", "content": results})
            if done is not None:
                return done, errs


# ---------------------------------------------------------------- pipeline

def judgment_index(index, state, key, out):
    for n in out.get(key, []):
        index.add(state.split("_")[0], n["id"], {**n, "type": key[:-1]})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--person", default="P001")
    ap.add_argument("--run-id", default=None)
    ap.add_argument("--until", default="S11", help="ここまで実行する（S0m, S1, ..., S11）")
    ap.add_argument("--approve", default="", help="通す確認点（例 0,1,3）。人が確かめずに進めたと記録する")
    a = ap.parse_args()

    roster = json.loads((ROOT / "scripts" / "qgen" / f"roster_{a.person}.json").read_text(encoding="utf-8"))
    periods = json.loads((ROOT / "scripts" / "qgen" / f"periods_{a.person}.json").read_text(encoding="utf-8"))["periods"]
    run = Run(a.run_id or f"{a.person}-{datetime.datetime.now():%Y%m%d-%H%M%S}")
    approved = {x.strip() for x in a.approve.split(",") if x.strip()}
    print(f"run: {run.dir}")

    # S0 / S0m
    seed = load_seed()
    masker = Masker(roster)
    records = build_records(seed, periods, masker)
    residue = sorted({x for r in records for x in masker.residue(r["text"] + r["recorder"] + r["heading"])})
    (run.dir / "private" / "mask_table.json").write_text(json.dumps(masker.table, ensure_ascii=False, indent=1), encoding="utf-8")
    run.write_state("S0", {"records": records})
    run.status["states"]["S0"] = {"state": "完了", "at": now(), "records": len(records)}
    run.status["states"]["S0m"] = {"state": "完了", "at": now(), "replaced_terms": len(masker.table), "residue": residue}
    run.save_status()
    if residue:
        raise SystemExit(f"マスクの残りがあります（確認点⓪で止めます）: {residue}")

    def review(no):
        rv = next(r for r in SCHEMAS["logic"]["reviews"] if r["id"] == no)
        if not rv["default_stop"]:
            run.status["reviews"][no] = {"state": "止めずに進めた（あとから確認）", "at": now()}
        elif no in approved:
            run.status["reviews"][no] = {"state": "人が確かめずに進めた（試作の実行。--approve）", "at": now()}
        else:
            run.status["reviews"][no] = {"state": "確認待ち", "at": now()}
            run.save_status()
            raise SystemExit(f"確認点 {no}（{rv['target']}）で止めました。確かめたら --run-id {run.id} --approve {no} で続けます。")
        run.save_status()

    review("0")
    if a.until == "S0m":
        return

    import anthropic  # the API is used only after masking
    # long thinking can leave the stream quiet for minutes; allow a long read timeout and retry
    client = anthropic.Anthropic(timeout=anthropic.Timeout(1800.0, read=1200.0, connect=10.0), max_retries=3)
    index = Index()
    for r in records:
        index.add("S0", r["id"], r)
    agent = Agent(client, run, masker, index, records)

    def stage(state, fn):
        out = run.read_state(state)
        if out is None:
            print(f"{state} …", flush=True)
            out, errs = fn()
            run.write_state(state, out)
            run.status["states"][state] = {"state": "完了", "at": now(), "unresolved_errors": errs}
            run.save_status()
        return out

    def recs_by_period():
        return {p["id"]: [{k: r[k] for k in ("id", "date", "recorder", "text")} for r in records if r["period"] == p["id"]] for p in periods}

    # S1 (records are passed period by period; earlier person/place nodes are carried over)
    s1 = {"nodes": [], "edges": []}
    rbp = recs_by_period()
    for p in periods:
        pid = p["id"]
        carried = [{k: n.get(k) for k in ("id", "type", "label", "fields")} for n in s1["nodes"] if n["type"] in ("person", "place")]
        part = stage(f"S1_{pid}", lambda: agent.run_state("S1", f"時期 {pid} の記録からライフヒストリー知識グラフを作ってください。\n前の時期で作った人・場所のノード:\n" +
                                                         json.dumps(carried, ensure_ascii=False) + f"\n時期 {pid} の記録:\n" + json.dumps(rbp[pid], ensure_ascii=False),
                                                         {"index": index}, periods, label=f"S1_{pid}"))
        for n in part["nodes"]:
            index.add("S1", n["id"], n)
        s1["nodes"] += part["nodes"]
        s1["edges"] += part["edges"]
    run.write_state("S1", s1)
    review("1")
    if a.until == "S1":
        return
    lh_summary = json.dumps([{k: n.get(k) for k in ("id", "type", "label", "fields", "mentioned_in")} for n in s1["nodes"]], ensure_ascii=False)

    # S2 / S3 per period
    leaves = []
    def walk(t):
        for n in t:
            walk(n["children"]) if n.get("children") else leaves.append(n["id"])
    walk(SCHEMAS["personal"]["tree"])
    s2, s3 = {}, {}
    for p in periods:
        pid = p["id"]
        recs = [r["id"] for r in records if r["period"] == pid]
        nodes = [n for n in s1["nodes"] if set(n.get("mentioned_in", [])) & set(recs) or n["type"] in ("person", "place")]
        s2[pid] = stage(f"S2_{pid}", lambda: agent.run_state("S2", f"時期 {pid} のパーソナル情報を作ってください。この時期の LH-KG ノード:\n" + json.dumps(nodes, ensure_ascii=False),
                                                            {"index": index, "period": pid, "leaves": leaves}, periods, label=f"S2_{pid}"))
        for path, ans in flatten_assessment(pid, s2[pid]).items():
            index.add("S2", path, {"id": path, "type": "assessment", **ans})
    for p in periods:
        pid = p["id"]
        recs = [r["id"] for r in records if r["period"] == pid]
        nodes = [n for n in s1["nodes"] if set(n.get("mentioned_in", [])) & set(recs)]
        s3[pid] = stage(f"S3_{pid}", lambda: agent.run_state("S3", f"時期 {pid} のアセスメント4シートを作ってください。この時期の LH-KG ノード:\n" + json.dumps(nodes, ensure_ascii=False) +
                                                            "\nこの時期の S2（パーソナル情報）:\n" + json.dumps(s2[pid], ensure_ascii=False),
                                                            {"index": index, "period": pid}, periods, label=f"S3_{pid}"))
        for path, ans in flatten_assessment(pid, s3[pid]).items():
            index.add("S3", path, {"id": path, "type": "assessment", **ans})
    review("2")
    if a.until in ("S2", "S3"):
        return

    def assess_text():
        flat = {}
        for p in periods:
            for d in (s2[p["id"]], s3[p["id"]]):
                for path, ans in flatten_assessment(p["id"], d).items():
                    if ans.get("status") != "記録なし":
                        flat[path] = {"status": ans["status"], "value": ans.get("value", "")}
        return json.dumps(flat, ensure_ascii=False)

    # S4 ⇄ S5
    s4 = stage("S4", lambda: agent.run_state("S4", "LH-KG から本人の意思を推定してください。LH-KG:\n" + lh_summary, {"index": index}, periods))
    judgment_index(index, "S4", "wills", s4)
    s5_prompt = lambda wills: ("本人の意思:\n" + json.dumps(wills, ensure_ascii=False) + "\nアセスメント（記録なし以外。キーが assessment の id）:\n" + assess_text())
    s5d = stage("S5_draft", lambda: agent.run_state("S5", s5_prompt(s4), {"index": index}, periods, label="S5_draft"))
    for g in s5d["gaps"]:
        index.add("S5", g["id"], {**g, "type": "gap"})
    s4r = stage("S4_review", lambda: agent.run_state("S4_review", "S5 のギャップを踏まえて、本人の意思を1回だけ見直してください。\n今の意思:\n" + json.dumps(s4, ensure_ascii=False) +
                                                     "\nギャップ:\n" + json.dumps(s5d, ensure_ascii=False) + "\nLH-KG:\n" + lh_summary, {"index": index}, periods))
    for g in s5d["gaps"]:  # draft gaps are superseded by the final S5
        index.nodes.pop(g["id"], None); index.state.pop(g["id"], None)
    for w in s4["wills"]:
        index.nodes.pop(w["id"], None); index.state.pop(w["id"], None)
    judgment_index(index, "S4", "wills", s4r)
    s5 = stage("S5", lambda: agent.run_state("S5", s5_prompt(s4r), {"index": index}, periods))
    judgment_index(index, "S5", "gaps", s5)
    review("3")
    if a.until in ("S4", "S5"):
        return

    j = lambda *outs: json.dumps(outs, ensure_ascii=False)
    s6 = stage("S6", lambda: agent.run_state("S6", "ギャップの阻害要因を取り出してください。\n" + j(s5) + "\nアセスメント:\n" + assess_text(), {"index": index}, periods))
    judgment_index(index, "S6", "obstacles", s6)
    s7 = stage("S7", lambda: agent.run_state("S7", "将来の見通しを書いてください。本人の意思:\n" + j(s4r) + "\nアセスメント（時期ごと）:\n" + assess_text() +
                                             "\nLH-KG の event:\n" + json.dumps([n for n in s1["nodes"] if n["type"] == "event"], ensure_ascii=False), {"index": index}, periods))
    judgment_index(index, "S7", "prospects", s7)
    s8 = stage("S8", lambda: agent.run_state("S8", "課題を整理し優先度を付けてください。\n" + j(s4r, s5, s6, s7), {"index": index}, periods))
    judgment_index(index, "S8", "issues", s8)

    s9 = stage("S9", lambda: agent.run_state("S9", "問い①を作ってください。本人の意思:\n" + j(s4r), {"index": index}, periods))
    for q in s9["questions"]:
        index.add("S9", q["id"], {**q, "type": "question"})
    s10 = stage("S10", lambda: agent.run_state("S10", "問い②を作ってください。\n" + j(s5, s6, s4r, s9), {"index": index}, periods))
    for q in s10["questions"]:
        index.add("S10", q["id"], {**q, "type": "question"})
    s11 = stage("S11", lambda: agent.run_state("S11", "問い③を作ってください。\n" + j(s7, s8, s4r, s9), {"index": index}, periods))
    for q in s11["questions"]:
        index.add("S11", q["id"], {**q, "type": "question"})

    # checks: chain / coverage / no_answer
    qs = s9["questions"] + s10["questions"] + s11["questions"]
    chain = {q["id"]: reaches_record(q["id"], index) for q in qs}
    referenced = {r for n in s1["nodes"] for r in n.get("mentioned_in", [])}
    flat_all = {k: v for p in periods for d in (s2[p["id"]], s3[p["id"]]) for k, v in flatten_assessment(p["id"], d).items()}
    coverage = {"records_referenced": f"{len(referenced & {r['id'] for r in records})}/{len(records)}",
                "assessment_with_evidence": f"{sum(1 for v in flat_all.values() if v.get('status') != '記録なし')}/{len(flat_all)}"}
    no_answer = run.read_state("check_no_answer")
    if no_answer is None:
        print("check_no_answer …", flush=True)
        payload = json.dumps([{"id": q["id"], "text": q["text"], "sub_questions": q.get("sub_questions", [])} for q in qs], ensure_ascii=False)
        agent.guard(payload)
        resp = client.beta.messages.create(
            model=MODEL, max_tokens=16000, betas=["server-side-fallback-2026-07-01"], fallbacks="default",
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": {
                "type": "object", "additionalProperties": False, "required": ["results"],
                "properties": {"results": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                                                                      "required": ["id", "has_answer", "reason"],
                                                                      "properties": {"id": {"type": "string"}, "has_answer": {"type": "boolean"}, "reason": {"type": "string"}}}}}}}},
            messages=[{"role": "user", "content": "次の問いそれぞれについて、支援方法の提案や答え（〜すべき、〜するとよい、特定の支援策を示す）が文に入っているかを判定してください。問いの形をとっていても、特定の支援策に誘導していれば has_answer を true にします。\n" + payload}],
        )
        run.trace("check_no_answer", {"at": now(), "request_id": getattr(resp, "_request_id", None), "usage": resp.usage.to_dict()})
        no_answer = json.loads(next(b.text for b in resp.content if b.type == "text"))
        run.write_state("check_no_answer", no_answer)
    run.status["checks"] = {"chain": chain, "coverage": coverage, "no_answer": no_answer["results"]}
    review("4")
    run.save_status()

    # write prototype/data/qgen.js (masked text only, no mask table)
    out = {
        "run_id": run.id, "model": MODEL, "created": now(), "person": a.person, "mock": "架空のシーズデータから生成（AI による推定の候補）",
        "periods": periods, "records": records, "lhkg": s1,
        "assessment": {p["id"]: {"personal": s2[p["id"]].get("personal", {}), **{k: s3[p["id"]].get(k) for k in ("behavior_check", "trait_check", "environment_check", "strength_check")}} for p in periods},
        "judgments": {"wills": s4r["wills"], "wills_before_review": s4["wills"], "gaps": s5["gaps"], "obstacles": s6["obstacles"], "prospects": s7["prospects"], "issues": s8["issues"]},
        "questions": qs, "status": run.status,
    }
    OUT_JS.write_text("// generated by scripts/generate_questions.py — masked text only; do not edit by hand\nwindow.QGEN = " +
                      json.dumps(out, ensure_ascii=False) + ";\n", encoding="utf-8")
    print(f"wrote {OUT_JS.relative_to(ROOT)}")
    bad = [k for k, v in chain.items() if not v]
    if bad:
        print("記録まで届かない問い:", bad)


if __name__ == "__main__":
    main()

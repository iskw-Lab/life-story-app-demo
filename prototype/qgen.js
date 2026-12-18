/* 問い生成の流れ (F-4, reference/spec.md): S0〜S11 の結果、確認点、パッチ、問い → 記録の連鎖.
 * Reads window.QGEN written by scripts/generate_questions.py (masked text only).
 * Human reviews, patches and added records persist only in this browser (localStorage).
 */
(() => {
  "use strict";
  const T = window.TOMONI;
  const { PID, store, esc, fmtDate, $ } = T;
  const Q = window.QGEN;
  const href = (extra = "") => `#/p/${PID}/qgen${extra ? "?" + extra : ""}`;

  store.d.qgenPatches ||= [];
  store.d.qgenAdded ||= [];
  store.d.qgenReviews ||= {};
  store.d.qgenQ ||= {};
  store.d.qgenRerun ||= [];
  store.d.personQs ||= [];

  const STATE_LABEL = {
    S0: "読み込み", S0m: "マスク（手元だけ）", S1: "ライフヒストリー知識グラフ", S2: "パーソナル情報（時期ごと）", S3: "アセスメント4シート（時期ごと）",
    S4: "本人の意思", S5: "現状と意向のギャップ", S6: "阻害要因", S7: "将来の見通し", S8: "課題の整理と優先度",
    S9: "問い①", S10: "問い②", S11: "問い③",
  };
  const STATES = Object.keys(STATE_LABEL);
  const REVIEWS = [
    { id: "0", after: "S0m", target: "マスクの結果", check: "名簿に無い名称の残り、置換語の当て方", stop: true },
    { id: "1", after: "S1", target: "ライフヒストリー知識グラフ", check: "出来事のまとめ方、抜け、関係者の役割、本人の言葉の取り違え、記録に書かれていない因果", stop: true },
    { id: "2", after: "S3", target: "パーソナル情報・アセスメント", check: "値の誤り、記録なしにされた項目に根拠となる記録が他にないか", stop: false },
    { id: "3", after: "S5", target: "本人の意思・ギャップ", check: "意思と一時的な選好の分け方、別の読み方の妥当性", stop: true },
    { id: "4", after: "S11", target: "問い", check: "問いの意味、支援方法や答えを含んでいないか、根拠のたどり方", stop: false },
  ];
  const REVIEW_MARK = ["⓪", "①", "②", "③", "④"];
  const QTYPE = { q1_always: "問い①・常に考える必要のある問い", q2_awareness: "問い②・気づきを与える問い", q3_future: "問い③・将来の可能性を考える問い" };
  const TYPE_LABEL = { record: "記録", event: "出来事", person: "人", place: "場所", expression: "本人の表出", interpretation: "解釈",
    assessment: "アセスメント", will: "本人の意思（推定の候補）", gap: "ギャップ", obstacle: "阻害要因", prospect: "将来の見通し", issue: "課題", question: "問い" };
  const OBS_KIND = { environment: "環境", practice: "支援の実践", physical: "身体の不調", interpretation: "解釈のずれ", opportunity: "機会の欠如" };
  const DIRECTION = { toward: "意思に近づく", away: "意思から遠ざかる", unclear: "分からない" };
  const PATCH_OPS = ["修正", "削除", "不採用"];

  // ---------------- index ----------------
  function flatten(period, a) {
    const f = {};
    for (const [leaf, ans] of Object.entries(a.personal || {})) f[`assessment:${period}/personal.${leaf}`] = ans;
    for (const [it, ans] of Object.entries(a.behavior_check || {})) f[`assessment:${period}/${it}`] = ans;
    (a.trait_check || []).forEach((row, i) => {
      if (row.target_behavior) f[`assessment:${period}/trait_check#${i + 1}/target_behavior`] = row.target_behavior;
      for (const [d, ans] of Object.entries(row.traits || {})) f[`assessment:${period}/trait_check#${i + 1}/${d}`] = ans;
    });
    (a.environment_check || []).forEach((row, i) => {
      if (row.scene) f[`assessment:${period}/environment_check#${i + 1}/scene`] = row.scene;
      for (const [it, ans] of Object.entries(row.items || {})) f[`assessment:${period}/environment_check#${i + 1}/${it}`] = ans;
    });
    for (const [it, ans] of Object.entries(a.strength_check || {})) f[`assessment:${period}/${it}`] = ans;
    return f;
  }
  const nodes = {}, stateOf = {}, users = {};
  function add(state, id, n) { nodes[id] = n; stateOf[id] = state; }
  if (Q) {
    Q.records.forEach((r) => add("S0", r.id, r));
    Q.lhkg.nodes.forEach((n) => add("S1", n.id, n));
    for (const p of Q.periods) {
      const a = Q.assessment[p.id] || {};
      for (const [id, ans] of Object.entries(flatten(p.id, { personal: a.personal }))) add("S2", id, { id, type: "assessment", period: p.id, ...ans });
      for (const [id, ans] of Object.entries(flatten(p.id, { ...a, personal: {} }))) add("S3", id, { id, type: "assessment", period: p.id, ...ans });
    }
    const J = Q.judgments;
    [["S4", "wills", "will"], ["S5", "gaps", "gap"], ["S6", "obstacles", "obstacle"], ["S7", "prospects", "prospect"], ["S8", "issues", "issue"]]
      .forEach(([s, k, t]) => (J[k] || []).forEach((n) => add(s, n.id, { ...n, type: t })));
    Q.questions.forEach((q) => add({ q1_always: "S9", q2_awareness: "S10", q3_future: "S11" }[q.type], q.id, { ...q, qtype: q.type, type: "question" }));
  }
  store.d.qgenAdded.forEach((r) => add("S0", r.id, { ...r, type: "record", kind: "added" }));
  const refsOf = (n) => (n.mentioned_in && n.mentioned_in.length ? n.mentioned_in : n.derived_from) || [];
  for (const [id, n] of Object.entries(nodes)) for (const r of refsOf(n)) (users[r] ||= []).push(id);

  // ---------------- patches → current state, stale marks ----------------
  const MAIN_FIELD = { question: "text", will: "statement", gap: "description", obstacle: "description", issue: "description", prospect: "if", assessment: "value", record: "text" };
  const mainField = (n) => MAIN_FIELD[n.type] || "label";
  function current(id) {
    const n = nodes[id];
    if (!n) return null;
    let c = { ...n };
    for (const p of store.d.qgenPatches.filter((x) => x.target === id)) {
      if (p.op === "修正") c = { ...c, [mainField(n)]: p.after, patched: true };
      if (p.op === "削除") c = { ...c, deleted: true };
      if (p.op === "不採用") c = { ...c, rejected: true };
    }
    return c;
  }
  function downstream(id, seen = new Set()) {
    for (const u of users[id] || []) if (!seen.has(u)) { seen.add(u); downstream(u, seen); }
    return seen;
  }
  function staleSet() {
    const s = new Set();
    for (const p of store.d.qgenPatches) for (const d of downstream(p.target)) s.add(d);
    return s;
  }
  function staleStates() {
    const st = new Set();
    for (const id of staleSet()) st.add(stateOf[id]);
    return st;
  }
  const textOf = (n) => {
    if (!n) return "";
    if (n.type === "record") return n.text;
    if (n.type === "assessment") return `${n.status}${n.value ? "：" + n.value : ""}`;
    if (n.type === "question") return n.text;
    if (n.type === "will") return n.statement;
    if (n.type === "prospect") return `もし ${n.if} → ${(n.then || []).join("／")}`;
    return n.description || n.label || (n.fields && (n.fields.description || n.fields.quote || n.fields.stance)) || "";
  };
  const nodeName = (id) => {
    const n = nodes[id];
    if (!n) return id;
    if (n.type === "record") return `${n.ref}（${fmtDate(n.date)}）`;
    if (n.type === "assessment") return id.replace(/^assessment:/, "アセスメント ");
    return `${id}${n.label ? " " + n.label : ""}`;
  };

  // ---------------- chain view ----------------
  function chainHtml(id, depth = 0, seen = new Set()) {
    const n = current(id);
    if (!n) return `<li>${esc(id)}（見つかりません）</li>`;
    const loop = seen.has(id);
    seen = new Set(seen).add(id);
    const refs = loop ? [] : refsOf(n);
    const label = `<span class="badge">${esc(TYPE_LABEL[n.type] || n.type)}</span> <a href="${href("node=" + encodeURIComponent(id))}">${esc(nodeName(id))}</a>${n.patched ? ' <span class="badge human">人が修正</span>' : ""}${n.deleted ? ' <span class="badge stop">削除</span>' : ""}${n.rejected ? ' <span class="badge stop">不採用</span>' : ""}`;
    const body = `<span class="chain-text">${esc(T.clip(textOf(n), 90))}</span>`;
    // links stay outside <summary> (no nested interactive content); the summary only toggles the evidence list
    if (!refs.length) return `<li><div class="chain-row">${label} ${body}</div></li>`;
    return `<li><div class="chain-row">${label} ${body}</div><details ${depth < 1 ? "open" : ""}><summary>根拠 ${refs.length}件<span class="sr-only">（${esc(id)}）</span></summary><ul class="chain">${refs.map((r) => chainHtml(r, depth + 1, seen)).join("")}</ul></details></li>`;
  }
  const questionsUsing = (id) => [...downstream(id)].filter((u) => nodes[u]?.type === "question");

  // ---------------- page parts ----------------
  function reviewState(rv) {
    const local = store.d.qgenReviews[rv.id];
    const run = Q?.status?.reviews?.[rv.id]?.state;
    return local ? `${local.decision}（${esc(local.who)}・${fmtDate(local.at.slice(0, 10))}）` : run || "未実行";
  }
  function flowHtml() {
    const stale = staleStates();
    const rows = [];
    for (const s of STATES) {
      const runSt = ["S1", "S2", "S3"].includes(s) ? (Object.keys(Q.status.states).some((k) => k.startsWith(s + "_")) ? "完了" : "未実行") : Q.status.states[s]?.state || (s === "S4" && Q.status.states.S4_review ? "完了" : "未実行");
      rows.push(`<li><span class="flow-id">${s}</span> ${esc(STATE_LABEL[s])} <span class="badge ${stale.has(s) ? "stop" : "ok"}">${stale.has(s) ? "古い（上流が直された）" : esc(runSt)}</span>${s === "S4" ? ' <span class="note">ギャップから1回見直し済み</span>' : ""}</li>`);
      const rv = REVIEWS.find((r) => r.after === s);
      if (rv) rows.push(`<li class="flow-review"><a href="#rv${rv.id}">確認点${REVIEW_MARK[+rv.id]} ${esc(rv.target)}</a> <span class="note">${rv.stop ? "止まる" : "止めずに進め、あとから見る"}・${esc(reviewState(rv))}</span></li>`);
    }
    return `<ol class="flow">${rows.join("")}</ol>`;
  }
  function reviewsHtml() {
    return REVIEWS.map((rv) => {
      const local = store.d.qgenReviews[rv.id];
      return `<section class="box rv" id="rv${rv.id}" tabindex="-1" aria-labelledby="rvh${rv.id}">
        <h3 class="box-h" id="rvh${rv.id}">確認点${REVIEW_MARK[+rv.id]} ${esc(rv.target)} <span class="badge">${rv.stop ? "止まる" : "止めない"}</span></h3>
        <p>確かめること：${esc(rv.check)}</p>
        <p class="note">実行時：${esc(Q.status.reviews?.[rv.id]?.state || "未実行")}${local ? `／この画面での判断：<b>${esc(local.decision)}</b>（${esc(local.who)}）${local.note ? `「${esc(local.note)}」` : ""}` : ""}</p>
        <form class="rv-form" data-rv="${rv.id}">
          <fieldset><legend>確認点${REVIEW_MARK[+rv.id]}の判断</legend>
            ${["そのまま進める", "直して進める", "止める"].map((d) => `<label><input type="radio" name="decision" value="${d}" ${local?.decision === d ? "checked" : ""} required> ${d}</label>`).join(" ")}
          </fieldset>
          <label>メモ（任意）<input name="note" value="${esc(local?.note || "")}"></label>
          <button class="btn small" type="submit">確認点${REVIEW_MARK[+rv.id]}の判断を記録する</button>
        </form></section>`;
    }).join("");
  }
  function questionCard(q) {
    const c = current(q.id);
    const stale = staleSet().has(q.id);
    const stt = store.d.qgenQ[q.id];
    const chosen = store.d.personQs.find((p) => p.source === q.id);
    const noAns = (Q.status.checks?.no_answer || []).find((x) => x.id === q.id);
    const chainOk = Q.status.checks?.chain?.[q.id];
    return `<article class="qsec" id="qg-${q.id}" tabindex="-1" aria-labelledby="qgh-${q.id}">
      <p class="q-kind">${esc(QTYPE[q.qtype])}（${esc(q.id)}）<span class="badge cand">AI による推定の候補</span>${q.related_q1 ? ` <span class="note">結び付く問い①：${esc(q.related_q1)}</span>` : ""}
        ${stale ? ' <span class="badge stop">古い（根拠が直された）</span>' : ""}${c.patched ? ' <span class="badge human">人が修正</span>' : ""}</p>
      <h3 class="q-title" id="qgh-${q.id}">${esc(c.text)}</h3>
      ${(q.sub_questions || []).length ? `<details><summary>副次的な問い（${q.sub_questions.length}件）<span class="sr-only">（${esc(q.id)}）</span></summary><ul>${q.sub_questions.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></details>` : ""}
      <p class="note">検査：記録まで${chainOk ? "たどれる" : "<b>たどれない</b>"}${noAns ? `／答えの混入：${noAns.has_answer ? `<b>あり（確認点④で見る）</b> ${esc(noAns.reason)}` : "なし"}` : ""}</p>
      <div class="q-actions">
        <a class="btn small" href="${href("node=" + encodeURIComponent(q.id))}">${esc(q.id)}の根拠をたどる</a>
        <button class="btn small" data-qg="${q.id}" data-v="採用" aria-pressed="${stt?.v === "採用"}">${esc(q.id)}を採用</button>
        <button class="btn small" data-qg="${q.id}" data-v="却下" aria-pressed="${stt?.v === "却下"}">${esc(q.id)}を却下</button>
        ${chosen ? `<span class="badge ok">${(chosen.chosen ?? (chosen.id === store.d.currentQ ? "選んだ" : "")) === "選んだ" ? "今回の問いに選んでいます" : "本人と確かめたいことの候補にした"}（${esc(chosen.id)}）</span> <a class="btn small" href="#/p/${PID}/guide?step=A1">「今回の問いを選ぶ」で選ぶ・外す<span class="sr-only">（${esc(q.id)}）</span></a>` : `<button class="btn small" data-qpick="${q.id}" ${stt?.v === "採用" ? "" : "disabled"} aria-describedby="pickNote">${esc(q.id)}を本人と確かめたいことの候補にする</button>`}
      </div>
      ${stt ? `<p class="q-state" role="status">状態：<b>${esc(stt.v)}</b>（${esc(stt.who || "")}）</p>` : ""}
    </article>`;
  }
  function patchForm(id) {
    const recOpts = Object.values(nodes).filter((n) => n.type === "record");
    return `<details class="card-like" id="patch"><summary>このノードを直す（パッチ）</summary>
      <form class="evt" id="patchForm" data-target="${esc(id)}">
        <p class="note">修正は根拠の記録とともに入力します。記録に無いこと（支援者の知識）は使いません。記録に無いことを反映するときは、先に下の「記録を追加する」で根拠の記録を足してください。</p>
        <label>操作<select name="op">${PATCH_OPS.map((o) => `<option>${o}</option>`).join("")}</select></label>
        <label>修正後の内容（修正のとき）<textarea name="after" rows="2">${esc(textOf(current(id)))}</textarea></label>
        <label>根拠の記録（1件以上。複数選べます）<select name="evidence" multiple size="5" required>${recOpts.map((r) => `<option value="${esc(r.id)}">${esc(r.ref)} ${esc(T.clip(r.text, 30))}</option>`).join("")}</select></label>
        <label>理由（必須）<textarea name="reason" rows="2" required></textarea></label>
        <p class="field-warn" id="patchErr" role="alert"></p>
        <button class="btn primary" type="submit">パッチを記録する</button>
      </form></details>
      <details class="card-like"><summary>記録を追加する（added）</summary>
        <form class="evt" id="addRecForm">
          <p class="note">出どころと日付を書きます。人の名前は置換語（［母］［職員A］など）で書いてください。追加した記録は、以後ほかの記録と同じように根拠にできます。</p>
          <label>出どころ（記録の種類）<input name="source" required placeholder="例: 支援記録／面談記録／医療機関の診断書"></label>
          <label>記録の日付<input type="date" name="date" required></label>
          <label>本文<textarea name="text" rows="3" required></textarea></label>
          <button class="btn" type="submit">記録を追加する</button>
        </form></details>`;
  }
  function nodePage(id) {
    const n = current(id);
    if (!n) return `<p class="empty">ノード ${esc(id)} は見つかりません。</p>`;
    const used = users[id] || [];
    const qs = questionsUsing(id);
    const patches = store.d.qgenPatches.filter((p) => p.target === id);
    const extra = [];
    if (n.type === "will") extra.push(`<p><b>種類：</b>${n.kind === "will" ? "時期をまたいで表れる意思" : "一時的な選好"}（${esc((n.periods || []).join("・"))}）</p>`,
      `<p><b>別の読み方：</b></p><ul>${(n.counter_readings || []).map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`,
      `<p class="note">AI による推定の候補です。確認点③で人が採否を決めます。採用するまで本人向けの画面には出しません。</p>`);
    if (n.type === "obstacle") extra.push(`<p><b>種類：</b>${esc(OBS_KIND[n.kind] || n.kind)}／<b>偏っている見方：</b>${esc(n.viewpoint)}</p>`);
    if (n.type === "prospect") extra.push(`<p><b>先例：</b>${esc(n.precedent?.kind === "effect" ? "支援の効果" : "見逃されたこと")}（${esc(n.precedent?.period)}）${esc(n.precedent?.description)}</p><p><b>向き：</b>${esc(DIRECTION[n.direction] || n.direction)}</p>`);
    if (n.type === "issue") extra.push(`<p><b>優先度：</b>${esc(n.priority)}／喫緊性 ${esc(n.urgency)}／結び付く意思 ${esc(n.will_relevance?.will)}：${esc(n.will_relevance?.reason)}</p>`);
    if (n.type === "gap") extra.push(`<p><b>過去（${esc(n.past_period)}）：</b>${esc(n.past)}</p><p><b>現在：</b>${esc(n.current)}</p>`);
    if (n.type === "record") extra.push(`<p class="note">記録者：${esc(n.recorder || n.source || "")}${n.kind === "added" ? "（人が追加した記録）" : ""}</p>`);
    return `
      <p class="lead-link"><a href="${href()}">← 問い生成の流れへ戻る</a></p>
      <h2 class="sub-h">${esc(TYPE_LABEL[n.type] || n.type)}：${esc(nodeName(id))} <span class="badge">${esc(stateOf[id])} ${esc(STATE_LABEL[stateOf[id]] || "")}</span>${staleSet().has(id) ? ' <span class="badge stop">古い</span>' : ""}</h2>
      <p class="gist">${esc(textOf(n))}</p>${extra.join("")}
      <div class="two-col">
        <section class="box" aria-labelledby="up-h"><h3 class="box-h" id="up-h">根拠（上流をたどる：問い → 判断 → アセスメント → LH-KG → 記録）</h3>
          ${refsOf(n).length ? `<ul class="chain">${refsOf(n).map((r) => chainHtml(r)).join("")}</ul>` : '<p class="empty">これ以上さかのぼる根拠はありません（記録）。</p>'}</section>
        <section class="box" aria-labelledby="down-h"><h3 class="box-h" id="down-h">このノードを使っているもの（逆向き）</h3>
          ${used.length ? `<ul class="tlinks">${used.map((u) => `<li><a href="${href("node=" + encodeURIComponent(u))}">${esc(nodeName(u))}</a></li>`).join("")}</ul>` : '<p class="empty">ありません。</p>'}
          <p class="tlinks"><b>このノードを直すと影響する問い：</b>${qs.length ? qs.map((q) => `<a href="${href("node=" + q)}">${esc(q)}</a>`).join("、") : "なし"}</p></section>
      </div>
      ${patches.length ? `<section aria-labelledby="ph"><h3 class="sub-h" id="ph">このノードへのパッチ（${patches.length}件）</h3>${patches.map((p) => `<div class="evt-item"><b>${esc(p.id)}</b> ${esc(p.op)}（${esc(p.editor)}・${fmtDate(p.at.slice(0, 10))}）<div>理由：${esc(p.reason)}</div><div>根拠：${p.evidence.map((e) => esc(nodes[e]?.ref || e)).join("、")}</div>${p.op === "修正" ? `<div>変更前：${esc(p.before)}</div><div>変更後：${esc(p.after)}</div>` : ""}<button class="btn small" data-unpatch="${esc(p.id)}">パッチ ${esc(p.id)} を外す</button></div>`).join("")}</section>` : ""}
      ${patchForm(id)}`;
  }
  function mainPage() {
    const stale = staleStates();
    const qs = Q.questions;
    const groups = ["q1_always", "q2_awareness", "q3_future"].map((t) => ({ t, list: qs.filter((q) => q.type === t) }));
    const ck = Q.status.checks || {};
    const chainBad = Object.entries(ck.chain || {}).filter(([, v]) => !v).map(([k]) => k);
    const ansBad = (ck.no_answer || []).filter((x) => x.has_answer).map((x) => x.id);
    const J = Q.judgments;
    return `
      <p class="note">ライフストーリー全体から、S0〜S11 の流れで支援者が考え続けるための問いを作ります。問いは支援者が考える材料です。本人と確かめたいこと（1〜3個）は、採用した問いを手がかりに0回目に本人と選びます。会議資料や本人向けの画面に全件は並べません。</p>
      <p><span class="badge cand">AI による推定の候補</span> <span class="badge mock">架空のシーズデータ</span> <span class="note">実行 ${esc(Q.run_id)}・${esc(Q.model)}・${esc(Q.created.slice(0, 10))}。文はすべてマスク後のもの（［母］［職員A］［施設A］など）。置換表はこの画面にはありません。</span></p>
      ${stale.size ? `<p class="field-warn" role="status">人のパッチにより、${[...stale].map((s) => esc(s)).join("・")} に「古い」印が付いています。再実行は人が指示します。</p>
        <p><button class="btn small" id="rerunBtn">再実行を指示する（記録だけ）</button> <span class="note">指示 ${store.d.qgenRerun.length}件。実際の再実行は <code>scripts/generate_questions.py</code> で行い、上流の修正内容（理由を含む）を添えます。</span></p>` : ""}
      <div class="two-col">
        <section class="box" aria-labelledby="fl-h"><h2 class="box-h" id="fl-h">流れとステートの状態</h2>${flowHtml()}</section>
        <section class="box" aria-labelledby="ck-h"><h2 class="box-h" id="ck-h">検査</h2>
          <ul>
            <li>根拠の連鎖：問い ${qs.length}件のうち、記録まで届かないもの ${chainBad.length}件${chainBad.length ? `（${chainBad.map(esc).join("、")}）` : ""}</li>
            <li>答えの混入：${ansBad.length}件${ansBad.length ? `（${ansBad.map(esc).join("、")}。確認点④で見る）` : ""}</li>
            <li>網羅：LH-KG から参照されている記録 ${esc(ck.coverage?.records_referenced || "—")}、記録に基づく値を持つアセスメント項目 ${esc(ck.coverage?.assessment_with_evidence || "—")}</li>
            <li>マスクの残り：${(Q.status.states.S0m?.residue || []).length}件（残りがあれば送信を止める）</li>
          </ul>
          <p class="note">判断のノード：本人の意思 ${J.wills.length}件（推定の候補）・ギャップ ${J.gaps.length}件・阻害要因 ${J.obstacles.length}件・将来の見通し ${J.prospects.length}件・課題 ${J.issues.length}件。LH-KG ${Q.lhkg.nodes.length}ノード。</p></section>
      </div>
      <section aria-labelledby="wl-h"><h2 class="sub-h" id="wl-h">本人の意思（推定の候補・確認点③で採否を決める）</h2>
        <ul>${J.wills.map((w) => { const c = current(w.id); return `<li><a href="${href("node=" + w.id)}">${esc(w.id)}</a> <span class="badge">${w.kind === "will" ? "時期をまたぐ" : "一時的な選好"}</span>${c.rejected ? ' <span class="badge stop">不採用</span>' : ""} ${esc(c.statement)} <span class="note">別の読み方 ${(w.counter_readings || []).length}件</span></li>`; }).join("")}</ul></section>
      ${groups.map((g) => `<section aria-labelledby="qg-${g.t}"><h2 class="sub-h" id="qg-${g.t}">${esc(QTYPE[g.t])}（${g.list.length}件）</h2>${g.list.map((q) => questionCard(nodes[q.id])).join("")}</section>`).join("")}
      <p class="note" id="pickNote">本人と確かめたいことの候補にできるのは、採用した問いだけです。候補は「出発点と確かめたいこと」で本人と選びます。</p>
      <h2 class="sub-h">確認点</h2>${reviewsHtml()}`;
  }

  // ---------------- render & events ----------------
  function render(params) {
    T.crumbs().innerHTML = `<a href="#/">ホーム</a> › <a href="#/p/${PID}">P001</a> › 問い生成の流れ`;
    const body = !Q ? `<p class="empty">問い生成の結果がまだありません。<code>scripts/generate_questions.py</code> を実行すると <code>prototype/data/qgen.js</code> ができます。</p>`
      : params.node ? nodePage(params.node) : mainPage();
    T.app().innerHTML = `<div class="detail-page">
      <div class="dash-head compact"><h1>P001 問い生成の流れ</h1><span style="flex:1"></span>
        <a class="btn small" href="#/p/${PID}/d/start">出発点と確かめたいこと</a>
        <a class="btn small" href="#/p/${PID}">← P001 の最初に戻る</a></div>
      <section class="panel detail-body">${body}</section></div>`;
    bind(params);
    if (params.at) document.getElementById(params.at)?.focus();
  }
  const rerender = (params, focusSel) => { render(params); if (focusSel) T.app().querySelector(focusSel)?.focus(); };
  function bind(params) {
    const app = T.app();
    app.querySelectorAll("[data-qg]").forEach((b) => (b.onclick = () => {
      const id = b.dataset.qg;
      store.d.qgenQ[id] = { v: b.dataset.v, who: T.role(), at: new Date().toISOString() }; store.save();
      rerender(params, `[data-qg="${id}"][data-v="${b.dataset.v}"]`); T.announce(`${id}を「${b.dataset.v}」にしました`);
    }));
    app.querySelectorAll("[data-qpick]").forEach((b) => (b.onclick = () => {
      const q = current(b.dataset.qpick);
      const pq = { id: `Q${store.d.personQs.length + 1}`, text: q.text, source: q.id, proposer: `支援者（AI の問い ${q.id} から選んだ）`, expressed: "", status: "候補", history: [{ at: new Date().toISOString(), what: "候補にした", why: `AI の問い ${q.id} を採用したため` }] };
      store.d.personQs.push(pq); store.save();
      rerender(params, `#qg-${q.id} .badge.ok`); T.announce(`${q.id}を本人と確かめたいことの候補 ${pq.id} にしました。出発点と確かめたいことで本人と選びます`);
    }));
    app.querySelectorAll(".rv-form").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const fd = new FormData(f);
      store.d.qgenReviews[f.dataset.rv] = { decision: fd.get("decision"), note: String(fd.get("note") || "").trim(), who: T.role(), at: new Date().toISOString() };
      store.save(); rerender({ ...params, at: `rv${f.dataset.rv}` }); T.announce(`確認点${REVIEW_MARK[+f.dataset.rv]}の判断「${fd.get("decision")}」を記録しました`);
    }));
    const pf = $("#patchForm");
    if (pf) pf.onsubmit = (e) => {
      e.preventDefault();
      const fd = new FormData(pf);
      const evidence = fd.getAll("evidence"), reason = String(fd.get("reason") || "").trim(), op = fd.get("op");
      const err = !evidence.length ? "根拠の記録を1件以上選んでください（根拠の無いパッチは受け付けません）" : !reason ? "理由を書いてください" : "";
      if (err) { $("#patchErr").textContent = err; pf.querySelector(evidence.length ? '[name="reason"]' : '[name="evidence"]').focus(); return; }
      const target = pf.dataset.target, n = current(target);
      store.d.qgenPatches.push({ id: `PA${store.d.qgenPatches.length + 1}`, op, target, before: textOf(n), after: op === "修正" ? String(fd.get("after") || "").trim() : "", evidence, reason, editor: T.role(), at: new Date().toISOString() });
      store.save();
      const affected = questionsUsing(target);
      rerender(params, "#ph"); T.announce(`パッチを記録しました。下流に「古い」印が付きました。影響する問い ${affected.length}件`);
    };
    const af = $("#addRecForm");
    if (af) af.onsubmit = (e) => {
      e.preventDefault();
      const fd = new FormData(af), no = String(store.d.qgenAdded.length + 1).padStart(3, "0");
      const r = { id: `rec:added:${no}`, ref: `added:${no}`, date: fd.get("date"), text: String(fd.get("text")).trim(), source: String(fd.get("source")).trim(), recorder: `${T.role()}が追加（${String(fd.get("source")).trim()}）`, at: new Date().toISOString() };
      store.d.qgenAdded.push(r); store.save();
      add("S0", r.id, { ...r, type: "record", kind: "added" });
      rerender(params, "#patch summary"); T.announce(`記録 ${r.ref} を追加しました。パッチの根拠に選べます`);
    };
    app.querySelectorAll("[data-unpatch]").forEach((b) => (b.onclick = () => {
      store.d.qgenPatches = store.d.qgenPatches.filter((p) => p.id !== b.dataset.unpatch); store.save();
      rerender(params, "h2"); T.announce(`パッチ ${b.dataset.unpatch} を外しました`);
    }));
    const rb = $("#rerunBtn");
    if (rb) rb.onclick = () => { store.d.qgenRerun.push({ states: [...staleStates()], who: T.role(), at: new Date().toISOString() }); store.save(); rerender(params, "#rerunBtn"); T.announce("再実行の指示を記録しました"); };
  }

  T.route(`#/p/${PID}/qgen`, "qgen", "P001 問い生成の流れ", (params) => render(params));
  window.QGEN_API = { current, nodes, questionsUsing };
})();

/* 事例画面・順番に進める・一覧で編集・今日の記録 (UI 改修 2026-12, reviews/PHRe-AI_UI改修指示書.md)
 * The guide and the list edit the same records: store.d.personQs (問い), store.d.plans (計画),
 * store.d.events (記録と「そのあと」). Edits keep before/after history; originals are never overwritten.
 * Uses window.TOMONI exported by app.js (and v3Items from views.js). Browser-local state only.
 */
(() => {
  "use strict";
  const T = window.TOMONI;
  const { M, PID, store, esc, fmtDate, $, clip } = T;
  const QG = window.QGEN;

  // ---------- saved-data version: back up the pre-revision data once, never rename keys ----------
  const BACKUP = `${T.KEY}_backup_v1`;
  try {
    const raw = localStorage.getItem(T.KEY);
    if (raw && !JSON.parse(raw).schema && !localStorage.getItem(BACKUP)) localStorage.setItem(BACKUP, raw);
  } catch (e) { /* storage unavailable */ }
  if (!store.d.schema) { store.d.schema = 2; store.save(); }
  store.d.personQs ||= [];
  store.d.plans ||= [];
  store.d.drafts ||= {};
  store.d.consents ||= [];
  store.d.lifeNotes ||= [];

  // ---------- small helpers ----------
  const PQ = `#/p/${PID}`;
  const nowIso = () => new Date().toISOString();
  const two = (x) => String(x).padStart(2, "0");
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
  const hhmm = () => { const d = new Date(); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
  const stamp = (iso) => { if (!iso) return ""; const d = new Date(iso); return `${d.getFullYear()}.${two(d.getMonth() + 1)}.${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
  const formObj = (f) => Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, String(v).trim()]));
  const unset = (v, label = "未確認") => (v ? esc(v) : `<span class="unset">${label}</span>`);
  const staffOnly = () => { if (T.role() === "本人") { location.replace(`${PQ}/v3`); return true; } return false; };

  // ---------- research-record stop (回答の見送り／試行の拒否／苦痛による中止／研究記録の停止希望) ----------
  const STOP_INFO = {
    "回答の見送り": "本人が今は答えない。未回答として残し、試行や記録は止めません。",
    "試行の拒否": "試行を止めます。研究記録と自動保存も止めます。必要な支援は続けます。",
    "苦痛による中止": "試行を止めます。研究記録と自動保存も止めます。必要な支援は続けます。",
    "研究記録の停止希望": "研究記録と自動保存を止めます。必要な支援は続けます。",
  };
  const researchStopped = () => !!store.d.researchStop;

  // ---------- questions (今回の問い) ----------
  const qsActive = () => store.d.personQs.filter((q) => q.status !== "終了" && q.decision !== "却下");
  const curQ = () => store.d.personQs.find((q) => q.id === store.d.currentQ) || null;
  function sourceOf(q) {
    const s = q.source || "";
    if (s.startsWith("meeting:")) { const mq = M.questions.find((x) => String(x["問ID"]) === s.slice(8)); return { label: `会議の問い（模擬）${mq ? `・${mq["種類"]}` : ""}`, research: mq ? `${mq["場面別の問い"]}（ねらい：${mq["設計上の目的"]}）` : "", scene: mq?.["参照場面ID"] || "", href: `${T.detailHref("questions", `q${s.slice(8)}`)}` }; }
    const g = QG?.questions.find((x) => x.id === s);
    if (g) return { label: `AI の問い ${g.id}（推定の候補）`, research: g.text, scene: "", href: `${PQ}/qgen?node=${encodeURIComponent(g.id)}` };
    return { label: "手入力", research: "", scene: "", href: "" };
  }
  function addQuestion({ text, source = "", proposer = "" }) {
    const id = `Q${store.d.personQs.length + 1}`;
    const q = { id, text, source, proposer, expressed: "", status: "候補", orig: { text, at: nowIso() }, history: [{ at: nowIso(), what: "候補にした", why: "" }] };
    store.d.personQs.push(q);
    return q;
  }

  // ---------- plans (試すこと) ----------
  const splitChange = (pl) => { const [a, b] = String(pl.change || "").split(" → "); return { from: pl.from ?? (b !== undefined ? a : ""), to: pl.to ?? (b !== undefined ? b : a || "") }; };
  const plansFor = (q) => store.d.plans.filter((pl) => (q ? pl.q === q.id || !pl.q : true));
  const activePlan = (q) => plansFor(q).filter((pl) => !pl.stopped).slice(-1)[0] || null;

  // ---------- one edit = one history entry with before/after; undo restores, never deletes records ----------
  function applyChanges(obj, vals, what, why = "") {
    const changes = Object.entries(vals).filter(([k, v]) => (obj[k] ?? "") !== v).map(([field, after]) => ({ field, before: obj[field] ?? "", after }));
    if (!changes.length) return 0;
    if (obj.text !== undefined && !obj.orig) obj.orig = { text: obj.text, at: obj.history?.[0]?.at || "" };
    for (const c of changes) obj[c.field] = c.after;
    (obj.history ||= []).push({ at: nowIso(), what, why, changes, by: T.role() });
    return changes.length;
  }
  const lastUndoable = (obj) => (obj.history || []).slice().reverse().find((h) => h.changes && !h.undone);
  function undo(obj) {
    const h = lastUndoable(obj);
    if (!h) return false;
    for (const c of h.changes) obj[c.field] = c.before;
    h.undone = nowIso();
    obj.history.push({ at: nowIso(), what: "取り消した", why: `${stamp(h.at)} の変更` });
    return true;
  }
  T.applyChanges = applyChanges;
  const FIELD_NAME = { text: "問いの文", easy: "本人に尋ねる言葉", owner: "担当", nextCheck: "確認日", from: "いまの関わり", to: "変えること", place: "場所", when: "時期", stop: "止める条件", consent: "試す意思の確かめ方", date: "日付", time: "時刻", recorder: "記録した人", status: "状態", kind: "種類", who: "だれの見方か", src: "もとの記録ID" };
  const historyHtml = (obj, names = {}) => (obj.history || []).length ? `<ol class="hist">${obj.history.map((h) => `<li${h.undone ? ' class="undone"' : ""}>${stamp(h.at)} ${esc(h.what)}${h.why ? `（${esc(h.why)}）` : ""}${h.undone ? " <span class=\"badge\">取り消し済み</span>" : ""}
      ${h.changes ? `<ul>${h.changes.map((c) => `<li>${esc(names[c.field] || FIELD_NAME[c.field] || c.field)}：「${esc(c.before) || "空欄"}」→「${esc(c.after) || "空欄"}」</li>`).join("")}</ul>` : ""}</li>`).join("")}</ol>` : '<p class="empty">まだ変更はありません。</p>';

  // ---------- stage (A–D) ----------
  const STAGES = [
    { id: "A", name: "これまでを知る", phase: "0回目" },
    { id: "B", name: "一緒に考える", phase: "1回目" },
    { id: "C", name: "試してみる", phase: "1.5回目" },
    { id: "D", name: "振り返る", phase: "2回目・まとめ・追跡" },
  ];
  const STEPS = [
    { id: "A0", stage: "A", title: "生活史をたどる", purpose: "生まれてから今までを、住まいの時期ごとにたどります。本人が表したこと、変わったこと、まだ分からないことを見つけて残します。" },
    { id: "A1", stage: "A", title: "今回の問いを選ぶ", purpose: "本人が大切にしていること、具体的な場面、本人の表現から、今回の問いを一つ選びます。" },
    { id: "A2", stage: "A", title: "出発点を残す", purpose: "問いを選んだときの様子を残し、あとで比べられるようにします。" },
    { id: "B1", stage: "B", title: "参加と記録の意思を確かめる", purpose: "参加するかと、記録してよいかを、別々に確かめます。" },
    { id: "B2", stage: "B", title: "違う見方を出し合う", purpose: "経験の違う人の見方を並べます。一つにまとめません。" },
    { id: "B3", stage: "B", title: "試すことを決める", purpose: "何を変えるか、担当、場所、時期、止める条件、次の確認日を決めます。" },
    { id: "C1", stage: "C", title: "今日のことを記録する", purpose: "計画を見ながら、したこと、本人がしたこと、どう応じたかを書きます。" },
    { id: "C2", stage: "C", title: "そのあとを追記する", purpose: "後日、本人の様子と自分に残ったことを分けて、同じ出来事に書き足します。" },
    { id: "D1", stage: "D", title: "三つの時点を並べる", purpose: "出発点、試したとき、そのあとを並べて、何が変わったかを見ます。" },
    { id: "D2", stage: "D", title: "見方と支援を見直す", purpose: "見方や支援を変えた理由を、もとの記録に結び付けて残します。" },
  ];
  // the stage follows the records (問い → 計画 → 記録); 振り返る is entered by choice in the guide
  function stageNow() {
    const q = curQ();
    if (!q) return "A";
    if (!activePlan(q)) return "B";
    return STEPS.find((s) => s.id === store.d.guide?.step)?.stage === "D" ? "D" : "C";
  }
  const stageName = (id) => { const s = STAGES.find((x) => x.id === id); return `${s.id} ${s.name}`; };
  const stagesHtml = (now) => `<ol class="stages" aria-label="四つの段階">${STAGES.map((s) => `<li class="${s.id === now ? "now" : ""}"${s.id === now ? ' aria-current="step"' : ""}><span class="stage-id" aria-hidden="true">${s.id}</span>${esc(s.name)}${s.id === now ? '<span class="sr-only">（いまの段階）</span>' : ""}</li>`).join("")}</ol>`;

  // ---------- 本人と見る: only shared items reach the person's screen ----------
  function contextItem() {
    const q = curQ();
    const shared = T.events().filter((e) => e.share?.easy && (!q || !e.q || e.q === q.id));
    if (shared.length) return shared[shared.length - 1].id;
    const sc = q ? sourceOf(q).scene : "";
    return sc && (T.v3Items?.() || []).some((x) => x.id === sc) ? sc : "";
  }
  const v3Href = (item = contextItem()) => `${PQ}/v3?from=${encodeURIComponent(location.hash || PQ)}${item ? `&item=${encodeURIComponent(item)}` : ""}`;

  // ---------- shared header for 事例・順番・一覧・記録 ----------
  function caseHead(active, title) {
    const stop = store.d.researchStop;
    const hp = T.healthPending().length;
    return `
      <div class="case-head">
        <div class="case-title"><h1 id="caseH" tabindex="-1">${esc(title)}</h1><span class="note">P001・<span class="badge mock">架空のデータ</span></span></div>
        <nav class="modes" aria-label="進め方を選ぶ"><ul>
          <li><a href="${PQ}/guide" ${active === "guide" ? 'aria-current="page"' : ""}>順番に進める</a></li>
          <li><a href="${PQ}/list${curQ() ? `?at=q-${curQ().id}` : ""}" ${active === "list" ? 'aria-current="page"' : ""}>一覧で編集</a></li>
          <li><a href="${v3Href()}">本人と見る</a></li>
        </ul></nav>
        <button class="btn stop-btn" id="stopToggle" aria-expanded="false" aria-controls="stopPanel">中止・見送り</button>
        <a class="btn dash-link" href="${PQ}/v1">ライフストーリー全体図</a>
        <a class="btn dash-link" href="${PQ}/overview">ダッシュボードで確認</a>
      </div>
      <section class="stop-panel" id="stopPanel" hidden aria-labelledby="stopH">
        <h2 id="stopH">中止・見送りを残す</h2>
        <form id="stopForm" class="evt">
          <fieldset><legend>どれにあたりますか？</legend>
            ${Object.entries(STOP_INFO).map(([k, v], i) => `<label class="radio stop-opt"><input type="radio" name="kind" value="${k}" ${i === 0 ? "required" : ""}><span><b>${k}</b><br><span class="note">${v}</span></span></label>`).join("")}
          </fieldset>
          <label>記録した人（任意）<input name="who" autocomplete="off"></label>
          <p class="note">振り返りの回答を、次の試行や研究記録への同意に使いません。</p>
          <div class="row-btns"><button class="btn primary" type="submit">残す</button><button class="btn" type="button" id="stopCancel">閉じる</button></div>
        </form>
      </section>
      ${stop ? `<section class="notice stop" aria-labelledby="rsH"><h2 id="rsH">研究記録を止めています</h2>
        <p>${stamp(stop.at)}・${esc(stop.kind)}。必要な支援は続けます。入力途中の内容は控えず、研究記録にも加えません。</p>
        <details><summary>研究記録を再開する</summary>
          <form id="resumeForm" class="evt">
            <label class="radio"><input type="checkbox" name="ok" required> 承認済みの手順で、本人の意思をあらためて確かめた</label>
            <label>確かめた人<input name="who" required></label>
            <button class="btn" type="submit">再開する</button>
          </form></details></section>` : ""}
      ${hp ? `<section class="notice alert" aria-labelledby="alH"><h2 id="alH">先に確かめること</h2>
        <p>身体の変化の記録 ${hp}件の、受診・対応が未確認です。対応先：看護の担当（模擬の割当：高橋）</p>
        <p><a href="${T.detailHref("health")}">身体の変化を確かめる</a></p></section>` : ""}`;
  }

  // ---------- drafts: kept while typing, cleared on save; never kept while research recording is stopped ----------
  function bindDrafts(root) {
    root.querySelectorAll("form[data-draft]").forEach((f) => {
      const key = f.dataset.draft;
      const d = store.d.drafts[key];
      const state = f.querySelector(".save-state");
      if (d && !researchStopped()) {
        for (const [k, v] of Object.entries(d)) {
          const els = f.querySelectorAll(`[name="${k}"]`);
          els.forEach((el) => { if (el.type === "radio") el.checked = el.value === v; else if (el.type !== "checkbox") el.value = v; });
        }
        const note = document.createElement("p");
        note.className = "draft-note";
        note.innerHTML = `入力途中の内容を戻しました（${stamp(d._at)}）。 <button class="btn small" type="button">入力途中の内容を消す</button>`;
        note.querySelector("button").onclick = () => { delete store.d.drafts[key]; store.save(); T.rerender(); T.announce("入力途中の内容を消しました"); };
        f.prepend(note);
        if (state) state.textContent = "未保存の変更があります";
      }
      f.addEventListener("input", () => {
        if (researchStopped()) { if (state) state.textContent = "研究記録の停止中のため、入力途中の内容は控えていません"; return; }
        store.d.drafts[key] = { ...formObj(f), _at: nowIso() };
        store.save();
        if (state) state.textContent = "未保存の変更があります（入力途中の内容は控えています）";
      });
    });
  }
  const clearDraft = (key) => { delete store.d.drafts[key]; store.save(); };
  const blocked = () => `<p class="notice stop">研究記録を止めているため、ここには保存できません。必要な支援の記録は、施設の通常の記録で行ってください。</p>`;

  function bindHead(rerender) {
    const tg = $("#stopToggle"), pn = $("#stopPanel");
    if (tg) tg.onclick = () => { const open = pn.hidden; pn.hidden = !open; tg.setAttribute("aria-expanded", String(open)); if (open) pn.querySelector("input")?.focus(); };
    const sc = $("#stopCancel");
    if (sc) sc.onclick = () => { pn.hidden = true; tg.setAttribute("aria-expanded", "false"); tg.focus(); };
    const sf = $("#stopForm");
    if (sf) sf.onsubmit = (e) => {
      e.preventDefault();
      const { kind, who } = formObj(sf);
      const q = curQ(), pl = activePlan(q);
      (store.d.stops ||= []).push({ kind, who, at: nowIso(), q: q?.id || "", plan: pl?.id || "" });
      if (kind !== "回答の見送り") {
        if (kind !== "研究記録の停止希望" && pl) pl.stopped = { kind, at: nowIso() };
        store.d.researchStop = { kind, at: nowIso(), who };
        store.d.drafts = {}; // 入力途中の内容は研究記録に加えない
      }
      store.save(); rerender();
      $("#caseH")?.focus();
      T.announce(kind === "回答の見送り" ? "回答の見送りを残しました。未回答のままです" : `${kind}を残しました。研究記録を止めました。必要な支援は続けます`);
    };
    const rf = $("#resumeForm");
    if (rf) rf.onsubmit = (e) => {
      e.preventDefault();
      const { who } = formObj(rf);
      (store.d.stops ||= []).push({ kind: "研究記録の再開", who, at: nowIso() });
      delete store.d.researchStop; store.save(); rerender(); $("#caseH")?.focus();
      T.announce("研究記録を再開しました");
    };
  }

  // =====================================================================
  // 事例画面 #/p/P001
  // =====================================================================
  function renderCase() {
    if (staffOnly()) return;
    T.crumbs().innerHTML = `<a href="#/">ホーム</a> › P001`;
    const q = curQ(), pl = activePlan(q), stage = stageNow();
    const evs = T.events();
    const last = evs.filter((e) => !q || !e.q || e.q === q.id).slice(-1)[0];
    const primary = {
      A: store.d.lifeNotes.length ? { href: `${PQ}/guide?step=A1`, text: "今回の問いを選ぶ" } : { href: `${PQ}/guide?step=A0`, text: "生活史をたどる" },
      B: { href: `${PQ}/guide?step=${q && !activePlan(q) ? "B1" : "B3"}`, text: "試すことを決める" },
      C: { href: `${PQ}/record`, text: "今日のことを記録する" },
      D: { href: `${PQ}/guide?step=D1`, text: "振り返る" },
    }[stage];
    const qs = qsActive();
    T.app().innerHTML = `
      <div class="case">
        ${caseHead("case", "P001 の今")}
        <section class="panel now-card" aria-labelledby="nowH">
          <h2 id="nowH" class="sr-only">いまの段階と今回の問い</h2>
          <p class="now-stage"><span class="k">いまの段階</span> <b>${esc(stageName(stage))}</b></p>
          ${stagesHtml(stage)}
          <div class="now-q">
            <p class="k">今回の問い</p>
            ${q ? `<p class="q-big">${esc(q.text)}</p><p class="note">出典：${esc(sourceOf(q).label)}・${esc(q.status)}</p>` : `<p class="empty">まだ選んでいません。「${primary.text}」から選べます。</p>`}
            ${qs.length > 1 ? `<form class="q-switch" id="qSwitch"><label>別の問いに切り替える <select name="q">${qs.map((x) => `<option value="${x.id}" ${x.id === q?.id ? "selected" : ""}>${esc(x.id)}：${esc(clip(x.text, 36))}</option>`).join("")}</select></label> <button class="btn small" type="submit">切り替える</button></form>` : ""}
          </div>
          <div class="now-plan">
            <p class="k">試すこと</p>
            ${pl ? `<p>${esc(splitChange(pl).to) || '<span class="unset">未確認</span>'}</p>
              <p class="note">担当 ${unset(pl.owner, "未設定")}・次の確認日 ${pl.nextCheck || pl.afterglowDate ? esc(fmtDate(pl.nextCheck || pl.afterglowDate)) : '<span class="unset">未設定</span>'}・止める条件 ${unset(clip(pl.stop || "", 30), "未設定")}</p>` : `<p class="empty">まだ決めていません。</p>`}
          </div>
          <p class="now-actions">
            <a class="btn primary big" href="${primary.href}">${primary.text}</a>
            ${stage === "C" && last ? `<a class="btn" href="${PQ}/record?after=${last.id}">${fmtDate(last.date)} の記録に「そのあと」を追記</a>` : ""}
            ${primary.href.endsWith("A0") ? "" : `<a class="btn" href="${PQ}/guide?step=A0">生活史をたどる</a>`}
          </p>
        </section>
        <details class="card-like more-screens"><summary>ほかの画面を開く</summary>
          <ul class="link-list">
            <li><a href="${PQ}/v1">生活史の全体図</a></li>
            <li><a href="${PQ}/v2">出来事を文章で読む</a></li>
            <li><a href="${PQ}/qgen">問いの生成過程（AI の候補）</a></li>
            <li><a href="${PQ}/meeting">会議の進行</a></li>
            <li><a href="${PQ}/overview">ダッシュボード（全体を確認・A4で印刷）</a></li>
            <li><a href="${T.detailHref("reflection")}">振り返り</a>・<a href="${T.detailHref("awareness")}">気づき・未確認</a>・<a href="${T.detailHref("next")}">次にすること</a></li>
            <li><a href="${T.detailHref("practice", "conditions")}">研究用：評価表・参画と実施条件・事例横断の分析</a></li>
          </ul>
          <details><summary>研究用の情報</summary>
            <dl class="kv"><dt>研究上の回</dt><dd>${esc(STAGES.find((s) => s.id === stage).phase)}</dd>
              <dt>問いID</dt><dd>${esc(q?.id || "—")}${q?.source ? `（出典 ${esc(q.source)}）` : ""}</dd>
              <dt>計画ID</dt><dd>${esc(pl?.id || "—")}</dd>
              <dt>記録</dt><dd>${evs.length}件（中止・見送り ${(store.d.stops || []).filter((s) => s.kind !== "研究記録の再開").length}件）</dd></dl></details>
        </details>
      </div>`;
    bindHead(renderCase);
    const sw = $("#qSwitch");
    if (sw) sw.onsubmit = (e) => { e.preventDefault(); store.d.currentQ = formObj(sw).q; store.save(); renderCase(); $("#qSwitch select")?.focus(); T.announce(`今回の問いを ${store.d.currentQ} に切り替えました`); };
  }

  // =====================================================================
  // 今日の記録 #/p/P001/record  (C1/C2 of the guide use the same parts)
  // =====================================================================
  function planBox(q) {
    const pl = activePlan(q);
    return `<section class="plan-box" aria-labelledby="pbH"><h2 id="pbH" class="box-h">いまの計画</h2>
      <p><span class="k">今回の問い</span> ${q ? esc(q.text) : '<span class="unset">未選択</span>'}</p>
      <p><span class="k">試すこと</span> ${pl ? unset(splitChange(pl).to) : '<span class="unset">未設定</span>'}</p>
      ${pl ? `<p class="note">止める条件：${unset(pl.stop, "未設定")}</p>` : ""}</section>`;
  }
  function recordFormHtml(q) {
    if (researchStopped()) return blocked();
    const lastRec = T.events().slice().reverse().find((e) => e.recorder)?.recorder || "";
    return `<form id="recForm" class="evt rec-form" data-draft="record:${q?.id || "-"}" novalidate>
      <label>何をしましたか？<textarea name="change" rows="2" aria-describedby="recH1"></textarea></label>
      <p class="note" id="recH1">いつもと何を変えましたか？ 計画どおりでなくてもかまいません。</p>
      <label>本人はどうしましたか？<textarea name="expression" rows="2" aria-describedby="recH2 exprWarn"></textarea></label>
      <p class="note" id="recH2">言葉・視線・身振りを、見たまま書きます。</p>
      <p class="field-warn" id="exprWarn" role="status"></p>
      <label>どう応じましたか？<textarea name="response" rows="2"></textarea></label>
      <fieldset class="row3"><legend>日時と記録した人（確かめて、違っていれば直す）</legend>
        <label>日付<input type="date" name="date" value="${today()}"></label>
        <label>時刻<input type="time" name="time" value="${hhmm()}"></label>
        <label>記録した人<input name="recorder" value="${esc(lastRec)}" autocomplete="off"></label>
      </fieldset>
      <details><summary>くわしく書く（かけた言葉）</summary><label>かけた言葉（実際の言い方）<input name="words"></label></details>
      <p class="form-error" id="recErr" role="alert" hidden></p>
      <p class="save-state note"></p>
      <button class="btn primary" type="submit">記録する</button>
    </form>`;
  }
  function eventHtml(e, openAfter) {
    const fs = T.followupsOf(e);
    return `<article class="evt-card" id="ev-${e.id}" tabindex="-1" aria-labelledby="evh-${e.id}">
      <h3 id="evh-${e.id}">${fmtDate(e.date)}${e.time ? ` ${esc(e.time)}` : ""}・${unset(e.recorder, "記録者未記入")} <span class="note">${esc(e.id)}</span>
        ${e.stopped ? `<span class="badge stop">${esc(e.stopKind)}</span>` : ""}${e.share?.easy ? '<span class="badge">本人と見る言葉あり</span>' : ""}</h3>
      <dl class="kv"><dt>したこと</dt><dd>${unset(e.change, "未記入")}</dd><dt>本人がしたこと</dt><dd>${unset(e.expression, "未記入")}</dd>
        <dt>応じ方</dt><dd>${unset(e.response || e.hesitation, "未記入")}</dd>${e.words ? `<dt>かけた言葉</dt><dd>${esc(e.words)}</dd>` : ""}</dl>
      ${fs.length ? `<h4>そのあと</h4><ul class="after-list">${fs.map((f) => `<li><b>${f.date ? fmtDate(f.date) : stamp(f.at).slice(0, 10)}</b>${f.who ? `・${esc(f.who)}` : ""}
        <div>本人の様子：${unset(f.person, "未記入")}</div><div>自分に残ったこと：${unset(f.self, "未記入")}</div></li>`).join("")}</ul>` : ""}
      <details id="after-${e.id}" ${openAfter ? "open" : ""}><summary>そのあとを追記する<span class="sr-only">（${esc(e.id)}）</span></summary>
        ${researchStopped() ? blocked() : `<form class="evt after-form" data-ev="${e.id}" data-draft="after:${e.id}">
          <p class="note">そのあと、どうでしたか？ 本人の様子と、自分に残ったことを分けて書きます。</p>
          <label>日付<input type="date" name="date" value="${today()}"></label>
          <label>本人の様子<textarea name="person" rows="2"></textarea></label>
          <label>自分に残ったこと<textarea name="self" rows="2"></textarea></label>
          <label>記録した人<input name="who" autocomplete="off"></label>
          <p class="save-state note"></p>
          <button class="btn primary" type="submit">追記する</button></form>`}
      </details>
      <details><summary>日時・記録した人を直す<span class="sr-only">（${esc(e.id)}）</span></summary>
        <form class="evt ev-edit" data-ev="${e.id}">
          <div class="row3"><label>日付<input type="date" name="date" value="${esc(e.date)}"></label><label>時刻<input type="time" name="time" value="${esc(e.time || "")}"></label><label>記録した人<input name="recorder" value="${esc(e.recorder || "")}"></label></div>
          <label>直す理由<input name="why"></label>
          <div class="row-btns"><button class="btn" type="submit">直す</button>${lastUndoable(e) ? `<button class="btn" type="button" data-undo-ev="${e.id}">直前の変更を取り消す</button>` : ""}</div>
        </form>${(e.history || []).length ? historyHtml(e) : ""}</details>
      <details><summary>本人と見る言葉を用意する<span class="sr-only">（${esc(e.id)}）</span></summary>
        <form class="evt share-form" data-ev="${e.id}">
          <p class="note">本人と見るときは、ここに書いたやさしい言葉だけを出します。支援者の記録の文は出しません。本人と確かめるまで下書きです。</p>
          <label>本人に見せる言葉（下書き）<textarea name="easy" rows="2">${esc(e.share?.easy || "")}</textarea></label>
          <label>見出しの言葉<input name="word" value="${esc(e.share?.word || "")}" placeholder="例: しゃしんちょう"></label>
          <button class="btn" type="submit">保存する</button>
        </form>${e.share?.easy ? `<p><a href="${v3Href(e.id)}">この出来事を本人と見る</a></p>` : ""}</details>
    </article>`;
  }
  function eventsHtml(q, params, limit = 5) {
    const evs = T.events().filter((e) => !q || !e.q || e.q === q.id).slice().reverse();
    return `<section aria-labelledby="recentH"><h2 class="sub-h" id="recentH">直近の記録</h2>
      ${evs.slice(0, limit).map((e) => eventHtml(e, params.after === e.id)).join("") || '<p class="empty">まだ記録がありません。</p>'}
      ${evs.length > limit ? `<p><a href="${T.detailHref("practice")}">これまでの記録をすべて見る（${evs.length}件）</a></p>` : ""}</section>`;
  }
  function bindRecord(rerender) {
    const ex = $('#recForm [name="expression"]');
    if (ex) ex.addEventListener("input", () => { const w = T.expressionWarning(ex.value); const el = $("#exprWarn"); if (el.textContent !== w) el.textContent = w; });
    const rf = $("#recForm");
    if (rf) rf.onsubmit = (e) => {
      e.preventDefault();
      if (researchStopped()) return;
      const v = formObj(rf), err = $("#recErr");
      if (!v.change && !v.expression && !v.response) { err.hidden = false; err.textContent = "「何をしましたか？」「本人はどうしましたか？」「どう応じましたか？」のどれかを書いてください。"; rf.querySelector("textarea").focus(); return; }
      const q = curQ(), pl = activePlan(q);
      const id = `E${T.events().length + 1}`;
      T.events().push({ id, date: v.date || today(), time: v.time, recorder: v.recorder, change: v.change, expression: v.expression, response: v.response, words: v.words, q: q?.id || "", plan: pl?.id || "", stopKind: "", stopped: false, followups: [], at: nowIso() });
      clearDraft(rf.dataset.draft); store.save(); rerender();
      $(`#ev-${id}`)?.focus();
      T.announce(`記録しました（${id}）。あとで「そのあとを追記する」から書き足せます`);
    };
    T.app().querySelectorAll(".after-form").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      if (researchStopped()) return;
      const v = formObj(f), ev = T.events().find((x) => x.id === f.dataset.ev);
      if (!v.person && !v.self) { T.announce("本人の様子か、自分に残ったことを書いてください"); f.querySelector("textarea").focus(); return; }
      (ev.followups ||= []).push({ date: v.date, person: v.person, self: v.self, who: v.who, at: nowIso() });
      clearDraft(f.dataset.draft); store.save(); rerender();
      $(`#ev-${ev.id}`)?.focus();
      T.announce(`${ev.id} に、そのあとを追記しました`);
    }));
    T.app().querySelectorAll(".ev-edit").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const { why, ...v } = formObj(f), ev = T.events().find((x) => x.id === f.dataset.ev);
      const n = applyChanges(ev, v, "日時・記録した人を直した", why);
      store.save(); rerender(); $(`#ev-${ev.id}`)?.focus();
      T.announce(n ? `${ev.id} の日時・記録した人を直しました` : "変更はありませんでした");
    }));
    T.app().querySelectorAll("[data-undo-ev]").forEach((b) => (b.onclick = () => {
      const ev = T.events().find((x) => x.id === b.dataset.undoEv);
      undo(ev); store.save(); rerender(); $(`#ev-${ev.id}`)?.focus(); T.announce(`${ev.id} の直前の変更を取り消しました`);
    }));
    T.app().querySelectorAll(".share-form").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const v = formObj(f), ev = T.events().find((x) => x.id === f.dataset.ev);
      ev.share = v.easy ? { easy: v.easy, word: v.word, at: nowIso(), by: T.role() } : null;
      store.save(); rerender(); $(`#ev-${ev.id}`)?.focus();
      T.announce(v.easy ? "本人に見せる言葉を保存しました" : "本人に見せる言葉を外しました");
    }));
  }
  function renderRecord(params = {}) {
    if (staffOnly()) return;
    T.crumbs().innerHTML = `<a href="#/">ホーム</a> › <a href="${PQ}">P001</a> › 今日の記録`;
    const q = curQ();
    T.app().innerHTML = `
      <div class="case">
        ${caseHead("record", "今日のことを記録する")}
        <div class="rec-grid">
          <section class="panel" aria-label="記録する">${planBox(q)}${recordFormHtml(q)}</section>
          <div class="panel">${eventsHtml(q, params)}</div>
        </div>
      </div>`;
    const rr = () => renderRecord({ ...params, after: "" });
    bindHead(rr); bindRecord(rr); bindDrafts(T.app());
    if (params.after) { const d = $(`#after-${params.after}`); if (d) { d.scrollIntoView({ block: "start" }); d.querySelector("textarea")?.focus(); } }
  }

  // =====================================================================
  // 順番に進める #/p/P001/guide?step=A1
  // =====================================================================
  // ---------- 生活史をたどる (A0): periods follow the residence strip (S.places) ----------
  const NOTE_KINDS = ["本人が表したこと", "周りの見方", "まだ分からないこと"];
  function lifePeriods() {
    const by = T.birthYear;
    return T.S.places.map((p, i) => {
      const sc = T.scenes.filter((x) => x.date >= p.start && x.date < p.end);
      const ids = new Set(sc.map((x) => x.id));
      const voices = T.S.units.filter((u) => ids.has(u.sceneId)).flatMap((u) => (u.quotes || []).filter((x) => x.speaker === "本人").map((x) => ({ ...x, sceneId: u.sceneId })));
      const keyIds = new Set([...p.evidence.filter((id) => ids.has(id)), ...sc.filter((x) => x.personVoice).map((x) => x.id)]);
      const key = sc.filter((x) => keyIds.has(x.id)).slice(0, 4);
      const endY = p.end.slice(0, 4) >= "2026" ? null : +p.end.slice(0, 4);
      return { i, name: p.name, from: +p.start.slice(0, 4), to: endY, ageFrom: +p.start.slice(0, 4) - by, ageTo: (endY || 2026) - by, scenes: sc, voices, key, layers: T.LAYERS.map((l) => [l.name, sc.filter((x) => x.layers.includes(l.id)).length]) };
    });
  }
  const periodLabel = (p) => `${p.name}（${p.from}年〜${p.to ? p.to + "年" : "現在"}、${p.ageFrom}〜${p.ageTo}歳）`;
  const noteLine = (n) => `<span class="badge ${n.kind === "本人が表したこと" ? "ok" : "cand"}">${esc(n.kind)}</span> ${esc(n.text)}${n.who ? `（${esc(n.who)}の見方）` : ""}${n.src ? ` <a href="${PQ}/v2?focus=${encodeURIComponent(n.src)}">もとの記録（${esc(n.src)}）</a>` : ""}`;
  function lifeHistoryHtml() {
    const ps = lifePeriods();
    return `<section class="lh-over" aria-labelledby="lhOverH"><h3 id="lhOverH">全体の流れ</h3>
        <p class="note">横は年です。出来事を「病気・生活・社会制度」の3つの帯に置いています。図を選ぶと全体図が開きます。</p>
        <div class="viz mini-viz" id="lhViz"></div>
        <p class="row-btns"><a class="btn" href="${PQ}/v1">全体図で詳しく見る</a><a class="btn" href="${PQ}/v2">出来事を文章で読む</a></p></section>
      <ol class="lh-periods" aria-label="住まいの時期">${ps.map((p) => {
        const notes = store.d.lifeNotes.filter((n) => +n.period === p.i);
        return `<li class="lh-period" id="lh-${p.i}"><h3>${esc(periodLabel(p))}</h3>
          <p class="note">記録 ${p.scenes.length}件（${p.layers.map(([n, c]) => `${n} ${c}`).join("・")}）・自動で分けた候補です</p>
          <div class="lh-cols">
            <section aria-labelledby="lhv-${p.i}"><h4 id="lhv-${p.i}">本人の表現 <span class="badge cand">候補・要確認</span></h4>
              ${p.voices.length ? `<ul>${p.voices.slice(0, 3).map((x) => `<li>「${esc(x.text)}」 <a href="${PQ}/v2?focus=${x.sceneId}">もとの記録（${x.sceneId}）</a></li>`).join("")}</ul>${p.voices.length > 3 ? `<p class="note">ほか ${p.voices.length - 3}件</p>` : ""}` : '<p class="empty">記録の中に見つかっていません（未確認）。</p>'}</section>
            <section aria-labelledby="lhk-${p.i}"><h4 id="lhk-${p.i}">節目の出来事</h4>
              <ul>${p.key.map((x) => `<li><a href="${PQ}/v2?focus=${x.id}">${fmtDate(x.date)} ${esc(clip(x.text, 34))}<span class="note">（${x.id}）</span></a></li>`).join("")}</ul></section>
          </div>
          ${notes.length ? `<p class="k">残した気づき</p><ul class="lh-notes">${notes.map((n) => `<li>${noteLine(n)}</li>`).join("")}</ul>` : ""}
          <p><a href="${PQ}/v2?unit=place&focus=${p.scenes[0]?.id || ""}">この時期の出来事をすべて読む（${p.scenes.length}件）<span class="sr-only">：${esc(p.name)}</span></a></p></li>`;
      }).join("")}</ol>
      ${researchStopped() ? blocked() : `<form id="stepForm" class="evt" data-draft="guide:A0">
        <fieldset><legend>たどって気づいたことを残す（任意）</legend>
          <label>時期<select name="period">${ps.map((p) => `<option value="${p.i}">${esc(periodLabel(p))}</option>`).join("")}</select></label>
          <label>気づいたこと<textarea name="text" rows="2" aria-describedby="h-lhtext"></textarea></label>
          <p class="note" id="h-lhtext">例の形：「〜の場面で、〜していた」。推測には、だれの見方かを添えます。</p>
          <fieldset><legend>種類</legend>${NOTE_KINDS.map((k) => `<label class="radio"><input type="radio" name="kind" value="${k}"> ${k}</label>`).join("")}</fieldset>
          <div class="row3"><label>だれの見方か（周りの見方のとき）<input name="who" autocomplete="off"></label><label>もとの記録ID（任意）<input name="src" placeholder="例: C0402" autocomplete="off"></label></div>
          <p class="note">「次へ」で残します。種類を選ばなければ「まだ分からないこと」として残します。</p>
        </fieldset></form>`}`;
  }

  const CONSENT_SETS = {
    参加: ["参加したいと表した", "参加しないと表した", "いまは決めない", "回答を見送った"],
    記録: ["記録してよいと表した", "記録を希望しない", "いまは決めない", "回答を見送った"],
  };
  const lastConsent = (kind, q) => store.d.consents.filter((c) => c.kind === kind && (!q || c.q === q.id)).slice(-1)[0];
  function candidatesHtml() {
    const have = new Set(store.d.personQs.map((q) => q.source).filter(Boolean));
    const cur = curQ();
    const rows = [
      ...qsActive().map((q) => ({ v: q.id, text: q.text, note: `${q.id}・${sourceOf(q).label}` })),
      ...M.questions.filter((x) => !have.has(`meeting:${x["問ID"]}`)).map((x) => ({ v: `meeting:${x["問ID"]}`, text: x["場面別の問い"], note: `会議の問い（模擬）・${x["種類"]}` })),
      ...(QG?.questions || []).filter((g) => store.d.qgenQ?.[g.id]?.v === "採用" && !have.has(g.id)).map((g) => ({ v: g.id, text: g.text, note: `AI の問い ${g.id}（採用済みの候補）` })),
    ];
    return `<fieldset><legend>問いの候補（1〜3件を目安に）</legend>
      ${rows.map((r) => `<label class="radio cand-q"><input type="radio" name="pick" value="${esc(r.v)}" ${cur?.id === r.v ? "checked" : ""}><span>${esc(r.text)}<br><span class="note">${esc(r.note)}</span></span></label>`).join("")}
      <label class="radio cand-q"><input type="radio" name="pick" value="own"><span>自分たちで書く</span></label>
      <label>自分たちで書く問い<textarea name="own" rows="2"></textarea></label>
      <label>提案した人と立場<input name="proposer" placeholder="例: 本人（カード）／家族／支援員" autocomplete="off"></label>
    </fieldset>`;
  }
  function cluesHtml() {
    const sp = Object.values(store.d.startPoints || {}).map((p) => p.now).filter(Boolean);
    const focus = T.sceneById[M.info["場面ID"]];
    const voices = T.S.units.flatMap((u) => (u.quotes || []).filter((x) => x.speaker === "本人").map((x) => ({ ...x, sceneId: u.sceneId }))).slice(-4);
    return `<div class="clues">
      <section aria-labelledby="cl1"><h3 id="cl1">大切にしたいこと</h3>${sp.length ? `<ul>${sp.map((x) => `<li>${esc(clip(x, 60))}</li>`).join("")}</ul>` : '<p class="empty">まだ書かれていません（未確認）。</p>'}</section>
      <section aria-labelledby="cl2"><h3 id="cl2">具体的な場面</h3><p><a href="${PQ}/v2?focus=${focus.id}">${fmtDate(focus.date)} ${esc(T.recordTypeOf(focus))}（${focus.id}）</a></p></section>
      <section aria-labelledby="cl0"><h3 id="cl0">生活史から</h3>${store.d.lifeNotes.length ? `<ul>${store.d.lifeNotes.slice(-4).map((n) => `<li>${noteLine(n)}</li>`).join("")}</ul>` : '<p class="empty">まだ残していません。</p>'}<p><a href="${PQ}/guide?step=A0">生活史をたどる</a></p></section>
      <section aria-labelledby="cl3"><h3 id="cl3">本人の表現 <span class="badge cand">候補・要確認</span></h3><ul>${voices.map((x) => `<li>「${esc(x.text)}」 <a href="${PQ}/v2?focus=${x.sceneId}">もとの記録（${x.sceneId}）</a></li>`).join("")}</ul></section>
    </div>`;
  }
  const START_KEYS = [["now", "今大切にしたいこと・安心できること・困っていること", "本人が表したことをそのまま。周りの推測には、だれの見方かを添えます。"], ["scene", "出発点となる具体的な場面", "いつ・どこで・何を見るか。"], ["period", "比べる期間", ""], ["support", "参加と意思表明を支える工夫", "休みたい・やめたいときの表し方と応じ方。"]];
  function stepBody(step, q) {
    const needQ = `<p class="empty">先に「今回の問いを選ぶ」で問いを選んでください。空欄のまま進んでもかまいません。</p>`;
    switch (step.id) {
      case "A0": return lifeHistoryHtml();
      case "A1": return `${cluesHtml()}<form id="stepForm" class="evt" data-draft="guide:A1">${candidatesHtml()}</form>`;
      case "A2": {
        if (!q) return needQ;
        const p = (store.d.startPoints || {})[q.id] || {};
        return `<form id="stepForm" class="evt" data-draft="guide:A2:${q.id}">
          ${START_KEYS.map(([k, l, h]) => `<label>${l}<textarea name="${k}" rows="2" ${h ? `aria-describedby="h-${k}"` : ""}>${esc(p[k] || "")}</textarea></label>${h ? `<p class="note" id="h-${k}">${h}</p>` : ""}`).join("")}
          <label>出発点の記録が乏しいとき<select name="flag">${["", "比較困難", "遡及的な記録"].map((v) => `<option value="${v}" ${p.flag === v ? "selected" : ""}>${v || "該当しない"}</option>`).join("")}</select></label>
          <p class="note">空欄は「未確認」のまま残ります。</p></form>`;
      }
      case "B1": {
        const radios = (kind) => `<fieldset><legend>${kind}の意思</legend>${CONSENT_SETS[kind].map((o) => `<label class="radio"><input type="radio" name="${kind}" value="${o}"> ${o}</label>`).join("")}
          <p class="note">いま：${esc(lastConsent(kind, q)?.result || "まだ確かめていない")}</p></fieldset>`;
        return `<form id="stepForm" class="evt" data-draft="guide:B1">
          <p class="note">沈黙や無反応を、同意にも拒否にもしません。選ばなければ「まだ確かめていない」のままです。</p>
          <div class="two-col">${radios("参加")}${radios("記録")}</div>
          <label>確かめ方（本人に合う伝え方）<input name="method" placeholder="例: 写真カードで示した" autocomplete="off"></label>
          <label>確かめた人<input name="by" autocomplete="off"></label></form>`;
      }
      case "B2": return `<p>会議の進行画面で、見方を出し合い、並べて比べます。休憩や中断もそこで残せます。</p>
        <p class="row-btns"><a class="btn" href="${PQ}/meeting?step=questions">見方を出し合う（会議の進行）</a><a class="btn" href="${PQ}/meeting?step=compare">見方を並べて比べる</a></p>
        <p class="note">共通点・違い・まだ分からないことを残します。多数決で決めません。</p>`;
      case "B3": {
        if (!q) return needQ;
        const pl = activePlan(q) || {}, ch = splitChange(pl);
        const v = { ...pl, ...ch };
        return `<form id="stepForm" class="evt" data-draft="guide:B3:${q.id}">
          ${pl.id ? `<p class="note">計画 ${esc(pl.id)} を直します。一覧で編集しても同じ計画が変わります。</p>` : ""}
          <div class="two-col"><label>いまの関わり<textarea name="from" rows="2">${esc(v.from || "")}</textarea></label>
            <label>何を変えるか<textarea name="to" rows="2">${esc(v.to || "")}</textarea></label></div>
          <div class="row3"><label>担当<input name="owner" value="${esc(v.owner || "")}" autocomplete="off"></label><label>場所<input name="place" value="${esc(v.place || v.scene || "")}"></label><label>時期<input name="when" value="${esc(v.when || "")}"></label></div>
          <label>止める条件<textarea name="stop" rows="2">${esc(v.stop ?? "拒否・苦痛の表現があれば直ちに止め、必要な支援を続ける")}</textarea></label>
          <div class="two-col"><label>次の確認日<input type="date" name="nextCheck" value="${esc(v.nextCheck || v.afterglowDate || "")}"></label>
            <label>試す意思の確かめ方<input name="consent" value="${esc(v.consent || "")}"></label></div></form>`;
      }
      case "C1": return `${planBox(q)}${recordFormHtml(q)}`;
      case "C2": return eventsHtml(q, {}, 3);
      case "D1": {
        if (!q) return needQ;
        const p = (store.d.startPoints || {})[q.id] || {};
        const evs = T.events().filter((e) => !e.q || e.q === q.id);
        return `<div class="three-col">
          <section class="box" aria-labelledby="d1a"><h3 class="box-h" id="d1a">出発点</h3>${START_KEYS.map(([k, l]) => `<p><span class="k">${esc(l)}</span><br>${unset(p[k])}</p>`).join("")}</section>
          <section class="box" aria-labelledby="d1b"><h3 class="box-h" id="d1b">試したとき（${evs.length}件）</h3>${evs.map((e) => `<p><b>${fmtDate(e.date)}</b> ${esc(e.change || "")}<br>本人：${unset(e.expression, "未記入")}</p>`).join("") || '<p class="empty">記録はまだありません。</p>'}</section>
          <section class="box" aria-labelledby="d1c"><h3 class="box-h" id="d1c">そのあと</h3>${evs.flatMap((e) => T.followupsOf(e).map((f) => `<p><b>${f.date ? fmtDate(f.date) : fmtDate(e.date)}</b> 本人の様子：${unset(f.person, "未記入")}<br>自分に残ったこと：${unset(f.self, "未記入")}</p>`)).join("") || '<p class="empty">追記はまだありません。</p>'}</section>
        </div>`;
      }
      case "D2": {
        if (!q) return needQ;
        if (researchStopped()) return blocked();
        const evs = T.events().filter((e) => !e.q || e.q === q.id);
        const revs = (store.d.revisions || []).filter((r) => r.q === q.id);
        return `${revs.length ? `<h3>これまでの見直し</h3><ul>${revs.map((r) => `<li>${stamp(r.at)} 今のところの見方：${unset(r.view)}／理由：${unset(r.why)}／もとの記録：${esc(r.src || "未指定")}</li>`).join("")}</ul>` : ""}
          <form id="stepForm" class="evt" data-draft="guide:D2:${q.id}">
          <label>今のところの見方<textarea name="view" rows="2"></textarea></label>
          <label>そう考えた理由・変えた理由<textarea name="why" rows="2"></textarea></label>
          <label>もとの記録<select name="src"><option value="">選ばない</option>${evs.map((e) => `<option value="${e.id}">${fmtDate(e.date)} の記録（${e.id}）</option>`).join("")}<option value="${M.info["場面ID"]}">会議で見た場面（${M.info["場面ID"]}）</option></select></label>
          <label>まだ分からないこと<textarea name="unknown" rows="2"></textarea></label>
          <label>支援で変えること<textarea name="changeSupport" rows="2"></textarea></label>
          <details><summary>安心・表現・選択・拡大、ほかの変化も確かめる（必要なときだけ）</summary>
            ${["安心", "表現", "選択", "拡大", "ほかの変化"].map((a) => `<label>${a}<textarea name="vp_${a}" rows="1"></textarea></label>`).join("")}
          </details></form>
          <p class="row-btns"><a class="btn" href="${PQ}/guide?step=A1">次の問いを選ぶ</a><a class="btn" href="${PQ}/guide?step=B3">計画を見直す</a></p>`;
      }
    }
    return "";
  }
  const EXAMPLES = {
    A0: "気づきの例：「家庭の時期の記録では、姉が転がしたボールを目で追い、手で押し返していた」（見たことの記録 C0101）。",
    A1: "問いは「〜すると、何が変わるだろう？」の形にすると、答えを決めつけずに考えられます。",
    A2: "比べる期間の例：問いを選ぶ前の2週間。数を使うときは、数え方と期間も書きます。",
    B1: "確かめ方の例：「はい／いいえ／あとで」のカードを示し、指さしを待った。",
    B3: "止める条件の例：顔をそむける、手を払うなど、本人がいつも示す「いや」のサインが出たとき。",
    C1: "「楽しそう」などの印象ではなく、見たこと・聞いたことを書きます。",
    D2: "理由には、どの記録のどの様子からそう考えたかを書きます。",
  };
  // commit what is filled in; blanks stay 未確認
  function commitStep(step, f) {
    if (!f) return "";
    const v = formObj(f);
    const q = curQ();
    if (step.id === "A0") {
      if (!v.text || researchStopped()) return "";
      const n = { id: `N${store.d.lifeNotes.length + 1}`, period: v.period, text: v.text, kind: v.kind || "まだ分からないこと", who: v.who, src: v.src, at: nowIso(), by: T.role() };
      n.orig = { text: n.text, at: n.at }; n.history = [{ at: n.at, what: "残した", why: "" }];
      store.d.lifeNotes.push(n);
      return `${n.kind}として残しました`;
    }
    if (step.id === "A1") {
      if (!v.pick) return "";
      let target;
      if (v.pick === "own") { if (!v.own) return "問いの文が空欄のため、追加しませんでした"; target = addQuestion({ text: v.own, proposer: v.proposer }); }
      else if (v.pick.startsWith("meeting:")) { const mq = M.questions.find((x) => String(x["問ID"]) === v.pick.slice(8)); target = addQuestion({ text: mq["場面別の問い"], source: v.pick, proposer: v.proposer || "会議（模擬）" }); }
      else if (QG?.questions.some((g) => g.id === v.pick)) { target = addQuestion({ text: QG.questions.find((g) => g.id === v.pick).text, source: v.pick, proposer: v.proposer || "支援者（AI の候補から）" }); }
      else target = store.d.personQs.find((x) => x.id === v.pick);
      store.d.currentQ = target.id;
      return `今回の問いを ${target.id} にしました`;
    }
    if (step.id === "A2" && q) { (store.d.startPoints ||= {})[q.id] = { ...(store.d.startPoints[q.id] || {}), ...v, at: nowIso() }; return "出発点を保存しました"; }
    if (step.id === "B1") {
      const out = [];
      for (const kind of ["参加", "記録"]) if (v[kind]) { store.d.consents.push({ kind, result: v[kind], method: v.method, by: v.by, q: q?.id || "", at: nowIso() }); out.push(`${kind}：${v[kind]}`); }
      if (v["記録"] === "記録を希望しない") { (store.d.stops ||= []).push({ kind: "研究記録の停止希望", who: v.by, at: nowIso(), q: q?.id || "" }); store.d.researchStop = { kind: "研究記録の停止希望", at: nowIso(), who: v.by }; store.d.drafts = {}; }
      return out.length ? `${out.join("、")} を残しました` : "";
    }
    if (step.id === "B3" && q) {
      if (!v.from && !v.to && !v.owner) return "";
      const pl = activePlan(q);
      const vals = { from: v.from, to: v.to, owner: v.owner, place: v.place, when: v.when, stop: v.stop, nextCheck: v.nextCheck, consent: v.consent };
      if (pl) { if (!pl.q) vals.q = q.id; const n = applyChanges(pl, vals, "順番に進めるで直した"); if (n) pl.change = `${pl.from} → ${pl.to}`; return n ? `計画 ${pl.id} を直しました` : ""; }
      const id = `P${store.d.plans.length + 2}`; // P1 is the mock plan from the seed meeting
      store.d.plans.push({ id, q: q.id, meeting: "", ...vals, change: `${v.from} → ${v.to}`, at: nowIso(), history: [{ at: nowIso(), what: "決めた", why: "" }] });
      return `計画 ${id} を決めました`;
    }
    if (step.id === "D2" && q && !researchStopped()) {
      if (!Object.values(v).some(Boolean)) return "";
      (store.d.revisions ||= []).push({ q: q.id, ...v, at: nowIso(), by: T.role() });
      return "見直しを残しました";
    }
    return "";
  }
  function renderGuide(params = {}) {
    if (staffOnly()) return;
    T.crumbs().innerHTML = `<a href="#/">ホーム</a> › <a href="${PQ}">P001</a> › 順番に進める`;
    const saved = store.d.guide?.step;
    const step = STEPS.find((s) => s.id === params.step) || STEPS.find((s) => s.id === saved) || STEPS.find((s) => s.stage === stageNow());
    const i = STEPS.indexOf(step), q = curQ();
    store.d.guide = { step: step.id, at: nowIso() }; store.save();
    T.app().innerHTML = `
      <div class="case">
        ${caseHead("guide", "順番に進める")}
        <nav class="flow" aria-label="全体の流れ">
          ${stagesHtml(step.stage)}
          <ol class="flow-steps">${STEPS.filter((s) => s.stage === step.stage).map((s) => `<li><a href="${PQ}/guide?step=${s.id}" ${s.id === step.id ? 'aria-current="step"' : ""}>${esc(s.title)}</a></li>`).join("")}</ol>
          <p class="note">手順 ${i + 1} / ${STEPS.length}${STAGES.filter((s) => s.id !== step.stage).map((s) => ` ・ <a href="${PQ}/guide?step=${STEPS.find((x) => x.stage === s.id).id}">${esc(stageName(s.id))}へ</a>`).join("")}</p>
        </nav>
        <section class="panel guide-step" aria-labelledby="gsH">
          <p class="note">${esc(stageName(step.stage))}</p>
          <h2 id="gsH" tabindex="-1">${esc(step.title)}</h2>
          <p class="purpose">${esc(step.purpose)}</p>
          ${q && step.id !== "A1" ? `<p class="cur-q"><span class="k">今回の問い</span> ${esc(q.text)} <a href="${PQ}/list?at=q-${q.id}">一覧で直す</a></p>` : ""}
          ${stepBody(step, q)}
          ${EXAMPLES[step.id] ? `<details class="example"><summary>記入例を見る</summary><p>${esc(EXAMPLES[step.id])}</p></details>` : ""}
          <div class="guide-nav">
            <button class="btn" data-nav="prev" ${i === 0 ? "disabled" : ""}>前へ</button>
            <button class="btn" data-nav="save">途中で保存</button>
            <span style="flex:1"></span>
            <button class="btn primary" data-nav="next">${i === STEPS.length - 1 ? "終える" : "次へ"}</button>
          </div>
        </section>
      </div>`;
    const rr = () => renderGuide({ step: step.id });
    bindHead(rr); bindRecord(rr); bindDrafts(T.app());
    const lv = $("#lhViz");
    if (lv) { T.renderTimeline(lv, { compact: true, minW: 600 }); lv.onclick = () => (location.hash = `${PQ}/v1`); }
    T.app().querySelectorAll("[data-nav]").forEach((b) => (b.onclick = () => {
      const f = $("#stepForm"), nav = b.dataset.nav;
      if (nav === "save") {
        if (f && !researchStopped()) store.d.drafts[f.dataset.draft] = { ...formObj(f), _at: nowIso() };
        store.d.guide = { step: step.id, at: nowIso() }; store.save();
        T.announce(researchStopped() ? "位置を保存しました（研究記録の停止中のため、入力途中の内容は控えていません）" : "途中で保存しました。「順番に進める」から続きを開けます");
        return;
      }
      let msg = "";
      if (nav === "next") { msg = commitStep(step, f); if (f) clearDraft(f.dataset.draft); }
      store.save();
      if (nav === "next" && i === STEPS.length - 1) { delete store.d.guide; store.save(); location.hash = PQ; T.announce(`${msg ? msg + "。" : ""}終えました`); return; }
      const to = STEPS[nav === "prev" ? i - 1 : i + 1];
      location.hash = `${PQ}/guide?step=${to.id}`;
      if (msg) setTimeout(() => T.announce(msg), 50);
    }));
    if (params.step) $("#gsH")?.focus();
  }

  // =====================================================================
  // ダッシュボード #/p/P001/overview — display only: anyone can see where the conference stands.
  // No forms or editing controls here; changes are made on the case screens.
  // =====================================================================
  function nextItems(q, pl) {
    const out = [];
    const hp = T.healthPending().length;
    if (hp) out.push({ text: `身体の変化 ${hp}件の受診・対応を確かめる`, owner: "看護の担当（模擬の割当：高橋）", date: "" });
    if (pl) out.push({ text: `試すこと（計画 ${pl.id}）を確かめる`, owner: pl.owner, date: pl.nextCheck || pl.afterglowDate || "" });
    for (const x of qsActive().filter((x) => x.nextCheck || x.owner)) out.push({ text: `問い ${x.id} を確かめる`, owner: x.owner, date: x.nextCheck || "" });
    if (q && !lastConsent("参加", q)) out.push({ text: "本人の参加の意思を確かめる", owner: "", date: "" });
    if (q && !lastConsent("記録", q)) out.push({ text: "本人の記録の意思を確かめる", owner: "", date: "" });
    for (const e of T.events().filter((x) => !x.stopped && !T.followupsOf(x).length).slice(-3)) out.push({ text: `${fmtDate(e.date)} の記録に「そのあと」を追記する`, owner: e.recorder, date: "" });
    const fl = Object.keys(store.d.reviewFlags || {}).filter((k) => !/本人と確認/.test(store.d.reviewFlags[k].status || ""));
    if (fl.length) out.push({ text: `本人が「ちがう」とした記述 ${fl.length}件を本人と確かめる`, owner: "", date: "" });
    return out;
  }
  function renderOverview() {
    T.crumbs().innerHTML = `<a href="#/">ホーム</a> › <a href="${PQ}">P001</a> › ダッシュボード`;
    const q = curQ(), pl = activePlan(q), stage = stageNow();
    const evs = T.events(), stops = (store.d.stops || []).filter((x) => x.kind !== "研究記録の再開");
    const nFollow = evs.reduce((n, e) => n + T.followupsOf(e).length, 0);
    const stopCount = Object.keys(STOP_INFO).map((k) => [k, stops.filter((x) => x.kind === k).length + evs.filter((e) => e.stopped && e.stopKind === k).length]).filter(([, n]) => n);
    const sp = q ? (store.d.startPoints || {})[q.id] : null;
    const revs = (store.d.revisions || []).filter((r) => !q || r.q === q.id);
    const flags = Object.values(store.d.reviewFlags || {});
    const checks = store.d.personChecks || [];
    const rs = store.d.researchStop;
    const hp = T.healthPending().length;
    const kv = (rows) => `<dl class="tile-kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
    const consentText = (kind) => { const c = lastConsent(kind, q); return c ? `${esc(c.result)}<span class="note">（${stamp(c.at).slice(0, 10)}${c.method ? `・${esc(c.method)}` : ""}）</span>` : '<span class="unset">まだ確かめていない</span>'; };
    const ps = lifePeriods(), notes = store.d.lifeNotes;
    const nexts = nextItems(q, pl);
    T.app().innerHTML = `
      <div class="dash-a4 dash-view">
        <div class="dash-head compact">
          <h1>P001 ダッシュボード</h1>
          <span class="badge mock">架空のデータ</span>
          <span class="note">表示だけの画面です。内容を直すときは、カンファレンスの画面で行います。</span>
          <span style="flex:1"></span>
          <button class="btn small no-print" id="printBtn">A4で印刷</button>
        </div>

        <section class="panel now-strip" aria-labelledby="d-now">
          <h2 id="d-now">今の状況</h2>
          ${stagesHtml(stage)}
          ${rs ? `<p class="notice stop">研究記録を止めています（${stamp(rs.at)}・${esc(rs.kind)}）。必要な支援は続けています。</p>` : ""}
          ${hp ? `<p class="notice alert">先に確かめること：身体の変化の記録 ${hp}件の、受診・対応が未確認です。</p>` : ""}
          <div class="dash-now">
            ${kv([
              ["いまの段階", `<b>${esc(stageName(stage))}</b>`],
              ["今回の問い", q ? `${esc(q.text)}<span class="note">（${esc(q.id)}・${esc(sourceOf(q).label)}・${esc(q.status)}）</span>` : '<span class="unset">まだ選んでいない</span>'],
              ["試すこと", pl ? `${unset(splitChange(pl).to, "未記入")}${splitChange(pl).from ? `<span class="note">（いま：${esc(splitChange(pl).from)}）</span>` : ""}` : '<span class="unset">まだ決めていない</span>'],
            ])}
            ${kv([
              ["担当・次の確認日", pl ? `${unset(pl.owner, "未設定")}・${pl.nextCheck || pl.afterglowDate ? esc(fmtDate(pl.nextCheck || pl.afterglowDate)) : '<span class="unset">未設定</span>'}` : '<span class="unset">未設定</span>'],
              ["止める条件", pl ? unset(pl.stop, "未設定") : '<span class="unset">未設定</span>'],
              ["本人の参加の意思", q ? consentText("参加") : '<span class="unset">まだ確かめていない</span>'],
              ["本人の記録の意思", q ? consentText("記録") : '<span class="unset">まだ確かめていない</span>'],
            ])}
          </div>
        </section>

        <div class="dash-mid">
        <section class="panel story-strip" aria-labelledby="d-story">
          <div class="tile-h"><h2 id="d-story">生活史</h2>
            <span class="note">${T.LAYERS.map((l) => `<span class="layer-dot ld-${l.id}" aria-hidden="true"></span> ${l.name}`).join("　")}</span></div>
          <div class="dash-story"><div class="viz mini-viz" id="miniViz"></div><div>
          <p class="dash-periods">${ps.map((p) => `<span>${esc(periodLabel(p))} 記録 ${p.scenes.length}件</span>`).join("")}</p>
          <p class="k">生活史で気づいたこと（${notes.length}件）</p>
          ${notes.length ? `<ul class="lh-notes">${notes.slice(-3).map((n) => `<li>${noteLine(n)}</li>`).join("")}</ul>` : '<p class="empty">まだありません。</p>'}
          </div></div>
        </section>
        <section class="panel next-strip" aria-labelledby="d-next">
          <div class="tile-h"><h2 id="d-next">次にすること（${nexts.length}件）</h2></div>
          ${nexts.length ? `<table class="plain task-table"><caption class="sr-only">次にすること</caption>
            <thead><tr><th scope="col">すること</th><th scope="col">担当</th><th scope="col">確認日</th></tr></thead>
            <tbody>${nexts.map((t) => `<tr><th scope="row">${esc(t.text)}</th><td>${unset(t.owner, "未設定")}</td><td>${t.date ? esc(fmtDate(t.date)) : '<span class="unset">未設定</span>'}</td></tr>`).join("")}</tbody></table>` : '<p class="empty">いまはありません。</p>'}
        </section>
        </div>

        <div class="tile-row three">
          <section class="panel tile" aria-labelledby="d-q"><div class="tile-h"><h2 id="d-q">問い（${store.d.personQs.length}件）</h2></div>
            ${store.d.personQs.length ? `<ul class="dash-list">${store.d.personQs.map((x) => `<li>${x.id === q?.id ? '<span class="badge ok">今回</span> ' : ""}${esc(clip(x.text, 48))}<span class="note">（${esc(x.id)}・${esc(x.status)}${x.decision ? `・${esc(x.decision)}` : ""}${x.owner ? `・担当 ${esc(x.owner)}` : ""}）</span></li>`).join("")}</ul>` : '<p class="empty">まだ選んでいません。</p>'}
            <p class="note">候補：会議の問い（模擬）${M.questions.length}件・AI の問い（採用済み）${(QG?.questions || []).filter((g) => store.d.qgenQ?.[g.id]?.v === "採用").length}件</p></section>
          <section class="panel tile" aria-labelledby="d-rec"><div class="tile-h"><h2 id="d-rec">日常の記録</h2></div>
            ${kv([["記録", `${evs.length}件`], ["そのあと", `${nFollow}件`], ["中止・見送り", stopCount.length ? stopCount.map(([k, n]) => `${esc(k)} ${n}`).join("・") : "なし"]])}
            ${evs.length ? `<p class="k">最近の記録</p><ul class="dash-list">${evs.slice(-3).reverse().map((e) => `<li><b>${fmtDate(e.date)}</b> ${unset(clip(e.change || "", 30), "未記入")} → 本人：${unset(clip(e.expression || "", 30), "未記入")}<span class="note">（そのあと ${T.followupsOf(e).length}件）</span></li>`).join("")}</ul>` : '<p class="empty">まだありません。</p>'}</section>
          <section class="panel tile" aria-labelledby="d-rev"><div class="tile-h"><h2 id="d-rev">振り返りと本人の確認</h2></div>
            ${kv([
              ["出発点", sp && (sp.now || sp.scene) ? esc(clip(sp.now || sp.scene, 40)) : '<span class="unset">未確認</span>'],
              ["今のところの見方", revs.length ? `${esc(clip(revs.slice(-1)[0].view || "", 40)) || '<span class="unset">未記入</span>'}<span class="note">（見直し ${revs.length}回）</span>` : '<span class="unset">まだ見直していない</span>'],
              ["本人と見た回答", `${checks.filter((c) => c.value).length}件`],
              ["本人の「ちがう」", flags.length ? `${flags.length}件（${[...new Set(flags.map((f) => f.status))].map(esc).join("・")}）` : "なし"],
            ])}</section>
        </div>


      </div>`;
    T.renderTimeline($("#miniViz"), { compact: true, minW: 600 });
    $("#printBtn").onclick = () => window.print();
  }

  // =====================================================================
  // 一覧で編集 #/p/P001/list
  // =====================================================================
  function qRowHtml(q) {
    const src = sourceOf(q), cur = curQ()?.id === q.id;
    return `<article class="edit-card ${cur ? "current" : ""}" id="q-${q.id}" tabindex="-1" aria-labelledby="qh-${q.id}">
      <h3 id="qh-${q.id}">${esc(q.id)} ${cur ? '<span class="badge ok">今回の問い</span>' : ""} <span class="note">出典：${esc(src.label)}・${esc(q.status)}</span></h3>
      <div class="decide" role="group" aria-label="${esc(q.id)} の採否">
        <span class="k">採否</span>
        <button class="btn small" data-decide="${q.id}" data-v="採用" aria-pressed="${q.decision === "採用"}">採用<span class="sr-only">（${esc(q.id)}）</span></button>
        <button class="btn small" data-decide="${q.id}" data-v="却下" aria-pressed="${q.decision === "却下"}">却下<span class="sr-only">（${esc(q.id)}）</span></button>
        ${cur ? "" : `<button class="btn small" data-cur="${q.id}">今回の問いにする<span class="sr-only">（${esc(q.id)}）</span></button>`}
      </div>
      <form class="evt q-edit" data-q="${q.id}" data-draft="list:q:${q.id}">
        <label>問いの文（文章を直す）<textarea name="text" rows="2">${esc(q.text)}</textarea></label>
        <label>本人に尋ねる言葉（下書き。本人に出す前に人が確かめる）<input name="easy" value="${esc(q.easy || "")}"></label>
        <div class="row3"><label>担当<input name="owner" value="${esc(q.owner || "")}" autocomplete="off"></label><label>確認日<input type="date" name="nextCheck" value="${esc(q.nextCheck || "")}"></label>
          <label>変えた理由（任意）<input name="why"></label></div>
        <p class="save-state note">${lastUndoable(q) ? `保存済み（${stamp(lastUndoable(q).at)}）` : "保存済み"}</p>
        <div class="row-btns"><button class="btn primary" type="submit">保存する<span class="sr-only">（${esc(q.id)}）</span></button>
          ${lastUndoable(q) ? `<button class="btn" type="button" data-undo-q="${q.id}">直前の変更を取り消す<span class="sr-only">（${esc(q.id)}）</span></button>` : ""}</div>
      </form>
      <details><summary>もとの文・出典・履歴<span class="sr-only">（${esc(q.id)}）</span></summary>
        <dl class="kv"><dt>もとの文</dt><dd>${esc(q.orig?.text || q.text)}</dd>
          <dt>出典</dt><dd>${src.href ? `<a href="${src.href}">${esc(src.label)}</a>` : esc(src.label)}${q.proposer ? `・提案：${esc(q.proposer)}` : ""}</dd>
          ${src.research ? `<dt>研究用の原文</dt><dd>${esc(src.research)}</dd>` : ""}</dl>
        ${historyHtml(q)}</details>
    </article>`;
  }
  function planRowHtml(pl) {
    const v = { ...pl, ...splitChange(pl) };
    return `<article class="edit-card" id="pl-${pl.id}" tabindex="-1" aria-labelledby="plh-${pl.id}">
      <h3 id="plh-${pl.id}">計画 ${esc(pl.id)} <span class="note">${pl.q ? `問い ${esc(pl.q)}` : "問いに未接続"}${pl.meeting ? `・会議 ${esc(pl.meeting)}` : ""}</span>${pl.stopped ? ` <span class="badge stop">${esc(pl.stopped.kind)}で中止</span>` : ""}</h3>
      <form class="evt pl-edit" data-pl="${pl.id}" data-draft="list:pl:${pl.id}">
        <div class="two-col"><label>いまの関わり<textarea name="from" rows="2">${esc(v.from || "")}</textarea></label><label>何を変えるか<textarea name="to" rows="2">${esc(v.to || "")}</textarea></label></div>
        <div class="row3"><label>担当<input name="owner" value="${esc(v.owner || "")}" autocomplete="off"></label><label>場所<input name="place" value="${esc(v.place || v.scene || "")}"></label><label>確認日<input type="date" name="nextCheck" value="${esc(v.nextCheck || v.afterglowDate || "")}"></label></div>
        <label>止める条件<input name="stop" value="${esc(v.stop || "")}"></label>
        <p class="save-state note">保存済み</p>
        <div class="row-btns"><button class="btn primary" type="submit">保存する<span class="sr-only">（計画 ${esc(pl.id)}）</span></button>
          ${lastUndoable(pl) ? `<button class="btn" type="button" data-undo-pl="${pl.id}">直前の変更を取り消す<span class="sr-only">（計画 ${esc(pl.id)}）</span></button>` : ""}</div>
      </form>
      <details><summary>履歴<span class="sr-only">（計画 ${esc(pl.id)}）</span></summary>${historyHtml(pl)}</details>
    </article>`;
  }
  function flagLabel(id) {
    const ev = T.events().find((e) => e.id === id);
    if (ev) return { text: ev.share?.easy || "", href: `${PQ}/record?after=&at=ev-${id}`, src: `${fmtDate(ev.date)} の記録（${id}）` };
    const it = (T.v3Items?.() || []).find((x) => x.id === id);
    return { text: it ? it.text.replace(/\{([^|}]+)\|[^}]+\}/g, "$1") : "", href: `${PQ}/v2?focus=${id}`, src: `もとの記録（${id}）` };
  }
  function noteRowHtml(n) {
    const p = lifePeriods()[+n.period];
    return `<article class="edit-card" id="n-${n.id}" tabindex="-1" aria-labelledby="nh-${n.id}">
      <h3 id="nh-${n.id}">${esc(n.id)} <span class="note">${esc(p ? periodLabel(p) : "時期未設定")}</span></h3>
      <form class="evt n-edit" data-n="${n.id}" data-draft="list:n:${n.id}">
        <label>気づいたこと（文章を直す）<textarea name="text" rows="2">${esc(n.text)}</textarea></label>
        <div class="row3"><label>種類<select name="kind">${NOTE_KINDS.map((k) => `<option ${n.kind === k ? "selected" : ""}>${k}</option>`).join("")}</select></label>
          <label>だれの見方か<input name="who" value="${esc(n.who || "")}" autocomplete="off"></label>
          <label>もとの記録ID<input name="src" value="${esc(n.src || "")}" autocomplete="off"></label></div>
        <div class="row-btns"><button class="btn primary" type="submit">保存する<span class="sr-only">（${esc(n.id)}）</span></button>
          ${lastUndoable(n) ? `<button class="btn" type="button" data-undo-n="${n.id}">直前の変更を取り消す<span class="sr-only">（${esc(n.id)}）</span></button>` : ""}</div>
      </form>
      <details><summary>もとの文・履歴<span class="sr-only">（${esc(n.id)}）</span></summary>
        <dl class="kv"><dt>もとの文</dt><dd>${esc(n.orig?.text || n.text)}</dd></dl>${historyHtml(n, { text: "気づいたこと" })}</details>
    </article>`;
  }
  function flagsHtml() {
    const fl = Object.entries(store.d.reviewFlags || {});
    return `<section id="flags" tabindex="-1" aria-labelledby="flH"><h2 class="sub-h" id="flH">本人が「ちがう」と答えた記述（見直し対象 ${fl.length}件）</h2>
      <p class="note">もとの記述は残したまま、訂正の内容と確認の状況を結び付けます。本人と確かめるまで、本人向けの画面では確定した内容として出しません。</p>
      ${fl.map(([id, f]) => { const l = flagLabel(id); return `<article class="edit-card" aria-labelledby="flh-${id}"><h3 id="flh-${id}">${esc(l.src)} <span class="badge stop">${esc(f.status)}</span></h3>
        <p><span class="k">本人に見せた言葉</span> ${unset(l.text)}</p>
        <p class="note">${stamp(f.at)}・本人が「ちがう」${f.helper ? `・手伝った人 ${esc(f.helper)}（${esc(f.method || "方法未記入")}）` : "・本人が操作"}</p>
        <p><a href="${l.href}">もとの記録を開く（${esc(id)}）</a></p>
        ${(f.corrections || []).map((c) => `<p>${stamp(c.at)} 訂正：${esc(c.text)}（${esc(c.confirm)}・${esc(c.by || "記録者未記入")}）</p>`).join("")}
        <details><summary>訂正を記録する<span class="sr-only">（${esc(id)}）</span></summary>
          <form class="evt flag-form" data-flag="${esc(id)}">
            <label>訂正の内容（本人が伝えたこと）<textarea name="text" rows="2" required></textarea></label>
            <label>確認の状況<select name="confirm">${["本人と確認した", "本人未確認", "本人が回答を見送った"].map((o) => `<option>${o}</option>`).join("")}</select></label>
            <label>記録した人<input name="by" autocomplete="off"></label>
            <button class="btn" type="submit">記録する</button></form></details></article>`; }).join("") || '<p class="empty">ありません。</p>'}</section>`;
  }
  function renderList(params = {}) {
    if (staffOnly()) return;
    T.crumbs().innerHTML = `<a href="#/">ホーム</a> › <a href="${PQ}">P001</a> › 一覧で編集`;
    const qs = store.d.personQs, pls = store.d.plans;
    let bk = null; try { bk = localStorage.getItem(BACKUP); } catch (e) { bk = null; }
    T.app().innerHTML = `
      <div class="case">
        ${caseHead("list", "一覧で編集")}
        <p class="note">ここで直した内容は、「順番に進める」と同じ記録に反映されます。採否と文章の修正は別に残します。</p>
        <section aria-labelledby="lqH"><h2 class="sub-h" id="lqH">問い（${qs.length}件）</h2>
          ${qs.map(qRowHtml).join("") || `<p class="empty">まだありません。<a href="${PQ}/guide?step=A1">順番に進めるで問いを選ぶ</a></p>`}</section>
        <section aria-labelledby="lpH"><h2 class="sub-h" id="lpH">計画（${pls.length}件）</h2>
          ${pls.map(planRowHtml).join("") || '<p class="empty">まだありません。</p>'}
          <p class="note">模擬会議の計画 P1 は <a href="${T.detailHref("practice")}">記録の一覧</a> にあります。担当・確認日を持つ「次にすること」は <a href="${T.detailHref("next")}">次にすること</a> で直せます。</p></section>
        <section aria-labelledby="lnH"><h2 class="sub-h" id="lnH">生活史で気づいたこと（${store.d.lifeNotes.length}件）</h2>
          ${store.d.lifeNotes.map(noteRowHtml).join("") || `<p class="empty">まだありません。<a href="${PQ}/guide?step=A0">生活史をたどる</a></p>`}</section>
        ${flagsHtml()}
        <details class="card-like" id="storage"><summary>保存データ</summary>
          <p class="note">このブラウザの中だけに保存しています（キー ${esc(T.KEY)}）。外部には送りません。</p>
          ${bk ? `<p>改修前のデータの控えがあります。</p>
            <form id="restoreForm" class="evt"><label class="radio"><input type="checkbox" name="ok" required> 改修後に入力した内容が消えることを確かめた</label>
              <button class="btn" type="submit">改修前のデータに戻す</button></form>` : '<p class="note">改修前のデータの控えはありません（改修前に入力がなかったため）。</p>'}
        </details>
      </div>`;
    const rr = () => renderList({});
    bindHead(rr); bindDrafts(T.app());
    const after = (sel, msg) => { store.save(); rr(); $(sel)?.focus(); T.announce(msg); };
    T.app().querySelectorAll("[data-decide]").forEach((b) => (b.onclick = () => {
      const q = qs.find((x) => x.id === b.dataset.decide), v = q.decision === b.dataset.v ? "" : b.dataset.v;
      applyChanges(q, { decision: v }, v ? `${v}にした` : "採否を外した");
      after(`[data-decide="${q.id}"][data-v="${b.dataset.v}"]`, v ? `${q.id} を${v}にしました` : `${q.id} の採否を外しました`);
    }));
    T.app().querySelectorAll("[data-cur]").forEach((b) => (b.onclick = () => { store.d.currentQ = b.dataset.cur; after(`#q-${b.dataset.cur}`, `今回の問いを ${b.dataset.cur} にしました`); }));
    T.app().querySelectorAll(".q-edit").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const { why, ...v } = formObj(f), q = qs.find((x) => x.id === f.dataset.q);
      const n = applyChanges(q, v, "一覧で直した", why);
      clearDraft(f.dataset.draft);
      after(`#q-${q.id}`, n ? `${q.id} を保存しました。取り消すには「直前の変更を取り消す」を押してください` : "変更はありませんでした");
    }));
    T.app().querySelectorAll("[data-undo-q]").forEach((b) => (b.onclick = () => { const q = qs.find((x) => x.id === b.dataset.undoQ); undo(q); clearDraft(`list:q:${q.id}`); after(`#q-${q.id}`, `${q.id} の直前の変更を取り消しました`); }));
    T.app().querySelectorAll(".pl-edit").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const v = formObj(f), pl = pls.find((x) => x.id === f.dataset.pl);
      const n = applyChanges(pl, v, "一覧で直した");
      if (n) pl.change = `${pl.from} → ${pl.to}`;
      clearDraft(f.dataset.draft);
      after(`#pl-${pl.id}`, n ? `計画 ${pl.id} を保存しました` : "変更はありませんでした");
    }));
    T.app().querySelectorAll("[data-undo-pl]").forEach((b) => (b.onclick = () => { const pl = pls.find((x) => x.id === b.dataset.undoPl); undo(pl); pl.change = `${pl.from ?? ""} → ${pl.to ?? ""}`; clearDraft(`list:pl:${pl.id}`); after(`#pl-${pl.id}`, `計画 ${pl.id} の直前の変更を取り消しました`); }));
    T.app().querySelectorAll(".n-edit").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const v = formObj(f), n = store.d.lifeNotes.find((x) => x.id === f.dataset.n);
      const c = applyChanges(n, v, "一覧で直した");
      clearDraft(f.dataset.draft);
      after(`#n-${n.id}`, c ? `${n.id} を保存しました` : "変更はありませんでした");
    }));
    T.app().querySelectorAll("[data-undo-n]").forEach((b) => (b.onclick = () => { const n = store.d.lifeNotes.find((x) => x.id === b.dataset.undoN); undo(n); clearDraft(`list:n:${n.id}`); after(`#n-${n.id}`, `${n.id} の直前の変更を取り消しました`); }));
    T.app().querySelectorAll(".flag-form").forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const v = formObj(f), fl = store.d.reviewFlags[f.dataset.flag];
      (fl.corrections ||= []).push({ ...v, at: nowIso() });
      fl.status = v.confirm === "本人と確認した" ? "訂正を本人と確認" : "訂正案（本人未確認）";
      after("#flags", "訂正を記録しました。もとの記述は残しています");
    }));
    const rs = $("#restoreForm");
    if (rs) rs.onsubmit = (e) => { e.preventDefault(); try { localStorage.setItem(T.KEY, localStorage.getItem(BACKUP)); } catch (er) { /* storage unavailable */ } location.hash = PQ; location.reload(); };
    if (params.at) { const el = document.getElementById(params.at); if (el) { el.scrollIntoView({ block: "start" }); el.focus({ preventScroll: true }); } }
  }

  T.route(PQ, "case", "P001 の今", () => renderCase());
  T.route(`${PQ}/guide`, "guide", "P001 順番に進める", (p) => renderGuide(p));
  T.route(`${PQ}/list`, "list", "P001 一覧で編集", (p) => renderList(p));
  T.route(`${PQ}/record`, "record", "P001 今日のことを記録する", (p) => renderRecord(p));
  T.route(`${PQ}/overview`, "dash", "P001 ダッシュボード", () => { if (!staffOnly()) renderOverview(); });
  T.curQ = curQ;
  T.researchStopped = researchStopped;
})();

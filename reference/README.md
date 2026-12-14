# 問い生成 参照ファイル

ケア支援アプリを作るときに参照する最小構成のファイル．問い生成の部分の仕様と定義だけを含む．このフォルダだけで完結し，元のリポジトリ（モデル比較ベンチ）のコードやファイルを参照しない．

## ファイル

| ファイル | 内容 |
|---|---|
| `spec.md` | 問い生成の仕様書（目的，流れ，マスク，エージェント，人による確認と修正，検査）．最初に読む |
| `schemas/logic.json` | ステート（S0〜S11）・確認点・判断のノード・修正（パッチ）・検査の定義 |
| `schemas/masking.json` | 個人を特定できる名称等のマスク |
| `schemas/lhkg.json` | ライフヒストリー知識グラフのノード・エッジ |
| `schemas/personal.json` | アセスメントのパーソナル情報（人 → パーソナル情報／ADL／医療関係） |
| `schemas/sheets.json` | アセスメントの4シート（行動チェック・特性確認・環境確認・強み確認），時期の区切り，9下位領域 |
| `schemas/questions.json` | 3種類の問いの定義と出力形式 |

読む順：`spec.md` → `logic.json` →（S0m）`masking.json` →（S1）`lhkg.json` →（S2・S3）`personal.json`・`sheets.json` →（S9〜S11）`questions.json`．

## ファイルどうしの関係

```
masking.json ─→ lhkg.json の record（マスク後の文）
lhkg.json ──→ personal.json・sheets.json の回答（derived_from に LH-KG のノード ID）
personal.json・sheets.json ─→ logic.json の判断のノード（derived_from にアセスメントの記載）
logic.json ──→ questions.json の問い（derived_from に判断のノード ID）
```

## 出典

- 3つの問いの考え方，アセスメントの方針：モデル比較ベンチ（question-generate-bench）での定義．このベンチでは5モデルを比べ，形式・根拠・網羅のすべてと専門家レビューで Claude が最も良かったため，本仕様は Claude を前提にしている．
- `sheets.json`：強度行動障害支援者養成研修 実践演習1「アセスメントの方法」p.8–12（URL は `sheets.json` の `source`）．
- `personal.json`：personal_k_graph（人を中心とするパーソナル情報の知識グラフ）を知的障害・自閉症のある人向けに変更（変更点は `changes_from_source`）．
- `logic.json`：logic_k_graph（支援計画を立てる思考の流れ）の 1〜7 をステートにしたもの．

## 含めていないもの

- ライフヒストリーのデータ（架空事例も含む）と，元の参考資料（PDF，pptx，実践エッセイ，研究計画書）．仕様に必要な内容は上のファイルに書き写してある．
- プロンプトの全文．各ステートの指示の要点は `spec.md` §5 にあり，プロンプトはアプリ側で作る．
- モデル比較の評価コードと評価結果．

## 他の仕様書との組み合わせ

ケア支援アプリ全体の仕様書と組み合わせて使う．アプリ側でこのフォルダの定義を変える場合は，`schemas/` の JSON を正本として直し，`spec.md` には定義を書き写さない．

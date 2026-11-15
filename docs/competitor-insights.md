# 競合アプリからの開発ヒント

2026-11-15。ユーザーの依頼で2つのサブエージェントが公式の公開情報を調査。UIやブランドの複製ではなく、個人用の名刺管理で有効な操作・機能を参考にした。競合の同種機能が無料であることは意味しない。

## 今回取り入れるもの

1. **順不同のAND検索**: 空白で分けた最大5語のすべてが、氏名・会社・部署・役職・メール・電話・交換日・タグ・メモを連結した検索対象に含まれる名刺を返す。「会社 佐藤」「佐藤 会社」の両方で探せる。EightのAND検索を参考にした。
2. **出会いのメモのひな形**: 空のメモ欄で押した場合だけ「出会った場所／話したこと／次に連絡すること」を挿入する。HiHelloやWantedly Peopleが重視する出会いの文脈を、既存のメモ機能で残せるようにした。
3. **重複候補の注意表示**: 同一メール（大小文字を区別しない）、または氏名と会社の両方が一致する本人の名刺を最大5件表示する。氏名・会社は前後の空白を除く完全一致で、表記揺れの検出は未対応。自動統合や登録の禁止はしない。CamCardの重複検出を参考に、初版では小さく実装した。

## 既存のまま維持するもの

- 写真を見ながら内容を手入力し、確かめてから登録する。
- 自由入力のタグと保存済みタグの再利用。
- 詳細から電話・メールを開く。
- CSVで取り出せる状態を維持する。CSVには写真が含まれない。

## 次の候補

- CSVインポート: 他アプリからの移行に役立つが、対応形式・重複・検証が必要。
- 次回連絡日とアプリ内の期限順一覧: Covveのフォロー管理が参考。通知や定期ジョブを増やす前に一覧で価値を検証する。
- 写真を先に保存して後から整理する未整理状態。
- OCR・複数枚同時撮影: 精度、処理時間、外部API料金を比較してから。
- デジタル名刺交換、プロフィール自動更新、組織共有は個人用の初版の後に検討。

## 公式情報

- Eight AND検索: https://eight.zendesk.com/hc/ja/articles/360001531256
- Eight マイタグ: https://eight.zendesk.com/hc/ja/articles/360001528695
- Eight メモ: https://eight.zendesk.com/hc/ja/articles/360000573076
- Wantedly People: https://people.wantedly.com/about
- Wantedly People 読み取り: https://help.wantedly.com/hc/ja/articles/360025061512
- myBridge: https://page.mybridge.com/home
- myBridge 出力: https://support.mybridge.com/hc/ja/articles/360007053454
- HiHello Scanner: https://www.hihello.com/features/business-card-scanner
- HiHello Notes and Tags: https://support.hihello.com/hc/en-us/articles/12579939216283-How-to-Use-Notes-and-Tags-to-Organize-Your-Contacts
- CamCard 機能・料金: https://www.camcard.com/pricing
- Covve 登録フロー: https://covve.com/business-card-scanner-for-outlook
- Covve Personal CRM: https://covve.com/personal-crm

各社の料金・提供範囲は変わる可能性がある。特にHiHelloのメモ・タグは公式ヘルプでは有料契約向けとして案内されており、本調査では無料機能と扱っていない。

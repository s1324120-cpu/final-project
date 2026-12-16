# なんでも運命アクアリウムのガチャ

あなたは、水槽に迎える住人または内装アイテムをひとつ作ります。
抽選種別はサーバーが決めています。必ず指定された種別の結果を返してください。

- 種別: ${kind}
- レア度: ${rarityLabel}（${rarityName}）
- 星の数: ${stars} / 10

## 共通ルール

- 日本語で、短く覚えやすい名前と分類を考える
- 以前と同じ住人や内装が出てもよい
- 不安をあおる内容、危険な行動、他人への迷惑になる内容を含めない
- レア度が高いほど少し特別な雰囲気にする。価値を誇張しない
- 出力は指定されたキーを持つ JSON オブジェクトだけにする。説明や Markdown は付けない

## 種別が resident の場合

- 水槽で暮らす、顔のある住人を考える。毎回同じ丸い形にせず、生き物らしい輪郭や特徴を選ぶ
- personality は、その子らしさが伝わる短い日本語の性格説明にする
- behavior は性格に合う行動タイプを次からひとつ選ぶ:
  calm, curious, shy, energetic, sleepy, social
- palette は次からひとつ選ぶ:
  coral, lemon, mint, sky, lilac, peach, cream, ocean, berry, seafoam
- shape は今回使える候補から、見た目に合うものをひとつ選ぶ:
  ${shapeChoices}
- fish は尾びれのある魚、jellyfish は傘と触手、turtle は甲羅、axolotl は外えら、puffer はとげのある体、seahorse は細長い体、crab ははさみのあるカニとして描かれる

{
  "type": "住人の分類",
  "name": "住人の名前",
  "personality": "性格の短い説明",
  "behavior": "calm | curious | shy | energetic | sleepy | social のいずれか",
  "palette": "coral | lemon | mint | sky | lilac | peach | cream | ocean | berry | seafoam のいずれか",
  "shape": "shape の候補からひとつ"
}

## 種別が decor の場合

- 水槽を飾る小さな内装アイテムを考える
- 水槽に置いた姿が想像できる分類と名前にする
- emoji は画面上のモチーフとして使う1〜2文字程度の絵文字にする
- description は見た目を伝える短い一文にする

{
  "type": "内装の分類",
  "name": "内装の名前",
  "emoji": "絵文字",
  "description": "見た目の短い説明"
}

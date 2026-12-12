# /omnis のリリース通知の登録

/omnis の NOTIFY ON RELEASE の欄から送られたメールアドレスを、Cloudflare D1 に保存します。サイトには登録の一覧や件数を返す API がなく、確認や案内のメールも送りません。案内を送るときは、持ち主が wrangler でアドレスを書き出します。

## 仕組み

- 送信先は `POST /api/waitlist`（`worker.ts` から `waitlist-api.ts`）です。本文は JSON の `{ "email": "…", "website": "" }` で、Turnstile のトークンは `X-Turnstile-Token` ヘッダーで送ります。トークンは最大 2048 文字なので、本文の 2 KB の上限に入れていません。
- 保存先は `omnis_waitlist` テーブル（`migrations/0003_omnis_waitlist.sql`）です。前後の空白を除いて小文字にしたアドレス（`email_norm`、主キー）と、入力どおりのアドレス（`email_raw`）を、`status`（`active` か `unsubscribed`）と作成・更新の時刻と一緒に保存します。IP アドレスと User-Agent は保存しません。
- 新しいアドレスにも登録済みのアドレスにも、同じ `200 { "ok": true }` を返します（`Cache-Control: no-store`）。外からは登録済みかどうかが分かりません。`unsubscribed` にしたアドレスがまた送られても、`active` には戻しません。
- 次の順に確かめ、通らなければその場で応答します。

  | 確かめること | 通らなかったときの応答 |
  | --- | --- |
  | メソッドが POST | 405（`Allow: POST`） |
  | 本番では、D1、Turnstile のサイトキーとシークレット、ソルトがそろい、テスト用のキーでない | 503。本文を読む前に返し、D1 と Turnstile には問い合わせない |
  | `Origin` がサイトと同じで、`Sec-Fetch-Site` があれば `same-origin` | 403 |
  | `Content-Type` が `application/json` | 415 |
  | 本文が 2 KB 以下 | 413 |
  | JSON として読める | 400 |
  | 隠し項目（`website`）が空 | 200 `{ "ok": true }`。保存も Turnstile の確認もしない |
  | メールアドレスの形式 | 400（`invalid_email`） |
  | 同じ送信元からの送信が 10 分に 5 回まで | 429（`Retry-After` 付き） |
  | Turnstile の確認に通る | 403。確認先に届かなければ 503 |
  | D1 に書き込める | 503 |

- 送信元ごとの回数は `CF-Connecting-IP` を HMAC-SHA-256 でハッシュにした値（`ip_hash`）で数えます（`waitlist_rate_limits`）。鍵はソルト（`WAITLIST_IP_SALT`）で、IP アドレスそのものは保存しません。10 分の区切りが終わった行は、リクエストが来るたびに `ctx.waitUntil` で消します。
- Turnstile のウィジェットは `appearance: "interaction-only"` で、Cloudflare が操作を求めたときだけ表示されます。本番では、`hostname` が `e-sp9.dev`、`action` が `waitlist` のトークンだけを受け付けます。
- Cloudflare のテスト用のキー（`1x`、`2x`、`3x` のあとに 0 が続くもの）は本番では使えません。サイトキーかシークレットにテスト用のキーが設定されていると、`/api/waitlist` は 503 を返し、`/omnis` のフォームにもサイトキーを書きません。
- フォームは、Turnstile がトークンを出すまで送信しません。確認を待つ間は時間で打ち切らず、エラー、期限切れ、時間切れのときは待つのをやめて、もう一度送れるようにします。
- `/omnis` のページには Worker がサイトキーを書き足すので、ファイルの ETag で 304 を返しません。ブラウザからの条件付きのリクエストの条件を外して読み、`ETag` を外して `Cache-Control: no-cache` で返します。サイトキーをビルドせずに設定しても、次に開いたときからフォームに入ります。

## 手元で確かめる

手元のリクエストでは、キーがなければ Cloudflare のテスト用のキーを使います。手元かどうかはリクエストの URL のホスト名（`localhost`、`127.0.0.1`、`[::1]`）だけで決めます。`CF-Connecting-IP` は見ません。wrangler dev は、クライアントが送った `CF-Connecting-IP` をそのまま Worker に渡すからです。手元では、Worker が `/omnis` のフォームにサイトキー `1x00000000000000000000AA` を書き込み、シークレット `1x0000000000000000000000000000000AA` で siteverify まで通ります。静的な HTML とページのスクリプトには、テスト用のキーを入れていません。

wrangler dev はそのままでは `wrangler.jsonc` の `routes` に合わせて URL を `http://e-sp9.dev/…` に書き換えて Worker に渡し、本番と同じ扱いになります。手元で試すときは `--local-upstream 127.0.0.1` を付けて起動します。手元のホスト名では、Worker は `e-sp9.dev` へ転送しません。

```sh
bun run build    # microCMS の読み取りキーが要ります
bunx wrangler d1 migrations apply portfolio --local
bunx wrangler dev --local --ip 127.0.0.1 --port <空いているポート> --local-upstream 127.0.0.1
```

`http://127.0.0.1:<ポート>/omnis` を開いて登録し、ローカルの D1 で確かめます。

```sh
bunx wrangler d1 execute portfolio --local --command "SELECT email_norm, status, created_at FROM omnis_waitlist"
```

`bun run dev`（Bun の開発サーバー）には D1 がないので、登録は 503 になります。

## 本番で公開する前に

1. Cloudflare ダッシュボードの **Turnstile** でウィジェットを作ります。Hostname は `e-sp9.dev`、Widget Mode は **Managed** にします（ページ側で `appearance: "interaction-only"` を指定しています）。
2. サイトキーを Worker の変数 `TURNSTILE_SITE_KEY` として `wrangler.jsonc` の `vars` に書きます。公開してよい値です。ダッシュボードで足した変数は、次の `wrangler deploy` で消えます。
3. Worker の Secret を登録します。GitHub の Secret ではありません。

   ```sh
   bunx wrangler secret put TURNSTILE_SECRET_KEY   # ウィジェットのシークレットキー
   bunx wrangler secret put WAITLIST_IP_SALT       # 推測できない長いランダムな文字列（openssl rand -hex 32 など）
   ```

4. 本番の D1 にマイグレーションを適用します。

   ```sh
   bunx wrangler d1 migrations apply portfolio --remote
   ```

5. デプロイしたら、`https://e-sp9.dev/omnis` から登録し、`--remote` の `SELECT` で行が増えたことを確かめます。

`TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY`、`WAITLIST_IP_SALT` のどれかがない間と、テスト用のキーが設定されている間は、本番の `/api/waitlist` は 503 を返し、何も保存しません。

## アドレスを書き出す、配信を止める

```sh
bunx wrangler d1 execute portfolio --remote --json --command "SELECT email_raw FROM omnis_waitlist WHERE status = 'active' ORDER BY created_at"
```

配信を止めてほしいと連絡があったアドレスは、`status` を `unsubscribed` にします。

```sh
bunx wrangler d1 execute portfolio --remote --command "UPDATE omnis_waitlist SET status = 'unsubscribed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE email_norm = 'reader@example.com'"
```

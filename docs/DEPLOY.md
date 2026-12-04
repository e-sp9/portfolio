# 自動デプロイ

次のときに、GitHub Actions が Cloudflare Workers へ自動で公開します。
定義は [.github/workflows/deploy.yml](../.github/workflows/deploy.yml) です。

- `main` に push したとき（PR のマージを含む）
- microCMS で記事（`blogs`）、事例（`works`）、プロフィール（`profile`）を公開・更新・公開終了・削除したとき（[microCMS の Webhook](#microcms-の-webhook) の設定が必要）
- GitHub の **Actions → Deploy → Run workflow** から手動で起動したとき

## 動作

1. `bun install --frozen-lockfile`
2. `bun run build`（`dist/` を生成）
3. `bun run deploy`（`wrangler deploy`。手元で実行するのと同じコマンド）

- 同時に走るデプロイは1本だけです。実行中に次のデプロイが起動された場合、実行中のものは最後まで走り、新しいものはその後に実行されます。待っているデプロイがあるうちにさらに次が起動されると、待っていたほうは取り消され、最新の1本だけが残ります。
- 記事は、どの起動でもビルドの時点で microCMS から取得します。microCMS の Webhook から起動したときは、`main` の最新のコミットをビルドします。
- ビルドが失敗した場合はデプロイされません。
- ブログ（`/blog`）は、`bun run build` の中で microCMS の記事から生成します。Secret の `MICROCMS_SERVICE_DOMAIN` と `MICROCMS_API_KEY` は、ビルドのステップにだけ渡しています。ビルドは microCMS から記事を読むだけで、microCMS には書き込みません。
- `MICROCMS_SERVICE_DOMAIN` か `MICROCMS_API_KEY` がない場合や、microCMS から記事を取得できない場合は、ビルドが失敗してデプロイしません。本番の `/blog` は前回のデプロイのまま残ります。ブログを省いてビルドを続けることは、手元でも GitHub Actions でもしません。ブログのないサイトをデプロイすると、本番の `/blog` が消えるためです。

## Secret の登録

リポジトリに次の4つの Secret を登録します。どれも必須です。Cloudflare の2つが未登録だとデプロイのステップが認証エラーで失敗し、`MICROCMS_SERVICE_DOMAIN` と `MICROCMS_API_KEY` が未登録だとビルドのステップで失敗します。

| Secret 名 | 内容 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | 下記の権限で作成した API トークン |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID |
| `MICROCMS_SERVICE_DOMAIN` | microCMS のサービスドメイン（`xxx.microcms.io` の `xxx`） |
| `MICROCMS_API_KEY` | `blogs`、`works`、`profile` の3つの API を GET できる microCMS の API キー。付けるのは GET だけ（下の「4. works と profile を用意する」） |

### 1. Cloudflare の API トークンを作成する

1. Cloudflare ダッシュボードの **My Profile → API Tokens → Create Token** を開く。
2. **Create Custom Token** を選び、次の権限だけを付ける。

   | 種別 | 権限 | 対象 |
   | --- | --- | --- |
   | Account | Workers Scripts : Edit | このサイトのアカウントのみ |
   | Zone | Workers Routes : Edit | `e-sp9.dev` と `esp-9.dev` のみ |

   - Zone 側の権限は、`wrangler.jsonc` の `routes` でカスタムドメイン（`e-sp9.dev` / `www.e-sp9.dev` と、旧ドメインの `esp-9.dev` / `www.esp-9.dev`）を設定しているために付けています。ゾーンが2つあるので、**Zone Resources** には両方を入れます。
   - **Account Resources** と **Zone Resources** は「All」ではなく、該当のアカウントとゾーンに絞ってください。
   - KV・R2 などは使っていないので、それらの権限は不要です。D1 は閲覧数に使っています（下の「[閲覧数（D1）](#閲覧数d1)」）。
3. トークンを作成し、表示された値をコピーする（一度しか表示されません）。

初回の実行が権限不足（`Authentication error` など）で失敗した場合は、ログに出た API のパスを確認し、足りない権限だけを追加してください。
テンプレートの **Edit Cloudflare Workers** でも動きますが、不要な権限まで含まれます。

### 2. Cloudflare のアカウント ID を確認する

Cloudflare ダッシュボードの **Workers & Pages** の右側に表示される **Account ID** をコピーします。

### 3. GitHub に登録する

1. リポジトリの **Settings → Secrets and variables → Actions** を開く。
2. **New repository secret** で、上の表の Secret をそれぞれ登録する。microCMS の Secret は、手元の `.env` と同じ値です。

`gh` CLI を使う場合は、次のコマンドを実行すると値の入力を求められます（値がシェルの履歴に残りません）。

```bash
gh secret set CLOUDFLARE_API_TOKEN
gh secret set CLOUDFLARE_ACCOUNT_ID
gh secret set MICROCMS_SERVICE_DOMAIN
gh secret set MICROCMS_API_KEY
```

## ドメイン

サイトは `e-sp9.dev` で公開しています。`wrangler.jsonc` の `routes` で、Worker に次の4つのカスタムドメインを付けています。

| ホスト | 応答 |
| --- | --- |
| `e-sp9.dev` | サイトを返す |
| `www.e-sp9.dev` | `https://e-sp9.dev` の同じパスへ 301 で転送する |
| `esp-9.dev`（旧ドメイン） | 同上 |
| `www.esp-9.dev`（旧ドメイン） | 同上 |

- 転送は `worker.ts` が行います。パスとクエリは引き継ぎ、末尾が `?` だけの空のクエリは転送先で省きます。
- ほかのホストからの転送では、`http://` やポート付きの URL も `https://` の既定のポートへ1回で転送します。スキームとポートをそろえるのはこの転送のときだけで、`e-sp9.dev` へのリクエストは、Worker はホスト名だけを見て、`http://` でもポート付きでもそのまま返します。
- 旧ドメインの転送に、Cloudflare の Redirect Rules や Page Rules は使いません。Worker が転送するので要らず、使うと転送の決まりが2か所に分かれるためです。
- `esp-9.dev` と `www.esp-9.dev` を `routes` から外さないでください。wrangler（4.65）は `routes` のカスタムドメインを、この Worker のカスタムドメインの全体として Cloudflare に送ります。外すと、次のデプロイで旧ドメインが Worker から外れ、旧 URL が転送されなくなるおそれがあります。
- GitHub Actions のデプロイでは、wrangler は確認を出さずに、`routes` のホスト名でぶつかる DNS レコード（A、AAAA、CNAME）や、ほかの Worker に付いたカスタムドメインを置き換えます。`e-sp9.dev` と `www.e-sp9.dev` には A、AAAA、CNAME のレコードを作らないでください。MX と TXT のレコードはぶつかりません。
- 旧ドメインの転送と `routes` の2つは残し続けます。Google のサイト移転のガイドは、転送を原則として少なくとも1年残すように勧めています。Search Console のアドレス変更ツールの案内では少なくとも 180 日で、Google 検索から旧 URL への流入が続くならそれより長く残します。そのあいだ `esp-9.dev` のドメインの登録を更新し続けてください。アドレス変更ツールの案内は旧ドメインの登録を少なくとも1年続けることも勧めています。

### esp-9.dev から e-sp9.dev への切り替え（#131）

`e-sp9.dev` は Cloudflare Registrar で取得したので、ゾーンはすでに Cloudflare にあり、ネームサーバーの移行は要りません。

切り替えは2つの PR に分けて、順にマージします。

| | PR | 中身 |
| --- | --- | --- |
| ステップ 1 | 準備の PR（#133） | `routes` に4つのカスタムドメインを入れる。`e-sp9.dev` と `esp-9.dev` のどちらでもサイトを返し、`www.e-sp9.dev` は `https://e-sp9.dev` へ、`www.esp-9.dev` は `https://esp-9.dev` へ 301 で転送する |
| ステップ 2 | URL を `e-sp9.dev` にそろえる PR（#132、`Closes #131`） | 上の「ドメイン」のとおり |

1つの PR で切り替えない理由は次の2つです。

- wrangler deploy は Worker のコードを公開してからカスタムドメインを付けます。カスタムドメインの追加と旧ドメインからの転送を一度に公開すると、ドメインを付けられなかったときに、旧ドメインへのアクセスがまだつながらない `e-sp9.dev` へ転送され、サイトが止まります。ステップ 1 の Worker はどちらのドメインでもサイトを返すので、ドメインを付けられなくても旧ドメインは開けます。
- `e-sp9.dev` から `esp-9.dev` への 301 を一度でも返すと、ブラウザがその転送をキャッシュします。ステップ 2 の `esp-9.dev` から `e-sp9.dev` への 301 と合わせると、転送がループします（`ERR_TOO_MANY_REDIRECTS`）。ステップ 1 より前の Worker は `esp-9.dev` 以外のホストを `esp-9.dev` へ 301 で転送するので、その Worker に `e-sp9.dev` を付けないでください。ダッシュボードから付けることも含みます。

ステップ 1 の前

1. Cloudflare のダッシュボードで、`e-sp9.dev` のゾーンが `esp-9.dev` と同じアカウントにあり、状態が Active であることを確かめる。
2. `e-sp9.dev` と `www.e-sp9.dev` にぶつかるものがないことを確かめる。
   - `e-sp9.dev` の **DNS → Records** に、名前が `e-sp9.dev` か `www.e-sp9.dev` の A、AAAA、CNAME のレコードがない。MX と TXT のレコードはぶつかりません。
   - **Workers & Pages** のほかの Worker の **Settings → Domains & Routes** に、`e-sp9.dev` か `www.e-sp9.dev` が付いていない。

   GitHub Actions の wrangler は、ぶつかるレコードやほかの Worker のドメインを確認なしに置き換える設定を送ります。ダッシュボードでは、CNAME などがあるホストにカスタムドメインを足せません。見つかったときは、要らないレコードを削除し、ほかの Worker からドメインを外してから進めてください。残す必要があるものなら、ここで止めて相談してください。
3. **My Profile → API Tokens** で、GitHub の Secret `CLOUDFLARE_API_TOKEN` に登録したトークンを編集し、**Zone Resources** に `e-sp9.dev` を足す。Zone の権限 **Workers Routes : Edit** が `e-sp9.dev` にも効くようになります。`esp-9.dev` は残す。

ステップ 1

4. ステップ 1 の PR（#133）をマージする。
5. 次のすべてを確かめる。
   - **Actions → Deploy** が成功し、`bun run deploy` のログに4つのカスタムドメイン（`e-sp9.dev (custom domain)` など）が出ている。
   - **Actions → Deploy** に実行中と待機中の実行がなく、最後に成功した実行がステップ 1 のマージ以降のコミットをデプロイしている。ステップ 1 より前のコミットのデプロイは `routes` に旧ドメインの2つしかないので、あとから走ると `e-sp9.dev` と `www.e-sp9.dev` を Worker から外すおそれがあります。
   - 次のコマンドで、どちらも TLS のエラーなく 200 を返し、301 を返さない。

     ```bash
     curl -sI https://e-sp9.dev/    # 200
     curl -sI https://esp-9.dev/    # 200
     ```

ステップ 2

6. ステップ 2 の PR（#132）をマージする。
7. **Actions → Deploy** が成功したあと、次のコマンドで、応答がコメントのとおりになることを確かめる。

   ```bash
   curl -sI https://e-sp9.dev/               # 200
   curl -sI https://esp-9.dev/               # 301、location: https://e-sp9.dev/
   curl -sI https://www.esp-9.dev/           # 301、location: https://e-sp9.dev/
   curl -sI https://www.e-sp9.dev/           # 301、location: https://e-sp9.dev/
   curl -sI 'https://esp-9.dev/blog?x=1'     # 301、location: https://e-sp9.dev/blog?x=1
   curl -s https://e-sp9.dev/robots.txt      # Sitemap: https://e-sp9.dev/sitemap.xml
   ```

ステップ 2 のあと

8. Search Console で次を行う。すべて旧ドメインのプロパティと同じ Google アカウントで行います。
   - `e-sp9.dev` のプロパティを足して所有権を確認し、`https://e-sp9.dev/sitemap.xml` を送信する。ドメイン プロパティなら、確認の TXT レコードを `e-sp9.dev` の DNS に足します。TXT レコードは Worker のカスタムドメインとぶつかりません。追加と確認は、ステップ 1 の前に済ませてもかまいません。
   - 旧ドメインの `esp-9.dev` と `www.esp-9.dev` のプロパティがそれぞれあり、所有権を確認済みであることを確かめる。なければ足して確認する。アドレス変更ツールは指定したドメインの下のサブドメイン（`www` を含む）を移さないためです。
   - `esp-9.dev` と `www.esp-9.dev` のプロパティのそれぞれで、**設定 → アドレス変更** を開き、新しいサイトに `e-sp9.dev` のプロパティを選んで、検証のあと申請する。
9. microCMS の `profile` の MAKING で、名前が `esp-9.dev` の項目を `e-sp9.dev` に直して公開する。`cms/seed/profile.json` は直してあります。公開すると、Webhook からデプロイが起動します。

切り戻すとき

- ステップ 2 のあとで切り戻すときは、**Workers & Pages → portfolio → Deployments** で、ステップ 1 のバージョン（どちらのドメインでもサイトを返すもの）に戻してください。ステップ 1 より前のバージョンには戻さないでください。そのバージョンは `e-sp9.dev` を `esp-9.dev` へ 301 で転送するので、`esp-9.dev` から `e-sp9.dev` への 301 をキャッシュしたブラウザで転送がループします。
- ダッシュボードで戻しても `main` はステップ 2 のままなので、次のデプロイ（microCMS の Webhook から起動したものを含む）でステップ 2 がまた公開されます。切り戻したままにするなら、ステップ 2 を戻す PR を `main` にマージしてください。
- ステップ 1 のデプロイがドメインを付けられずに失敗しても、ステップ 1 の Worker は旧ドメインでサイトを返します。トークンの **Zone Resources** と手順 2 を確かめて直してから、**Actions → Deploy → Run workflow** で実行し直してください。

## 閲覧数（D1）

ブログの記事に出す閲覧数は、D1 のデータベース `portfolio` にあります（`wrangler.jsonc` の `VIEWS_DB`、#137）。Worker はすべてのページの閲覧を D1 に数えますが、ページに出し、`/api/views` で答えるのはブログの記事の数だけです。デプロイは Worker からこのデータベースを使えるようにするだけで、テーブルは作りません。

- テーブルは `VIEWS_DB` を足したデプロイの前に、D1 を編集できる Cloudflare のアカウントで手元から作ってください（`bunx wrangler d1 migrations apply portfolio --remote`）。テーブルがない間は閲覧数を数えず、記事にも出しません。テーブルがなくても、ページの配信とほかの記録は変わりません。
- D1 で数え始める前の閲覧数を Analytics Engine の記録から足す手順は、[ANALYTICS.md の View counts (D1)](ANALYTICS.md#view-counts-d1) にあります。
- GitHub Actions のトークン（`CLOUDFLARE_API_TOKEN`）で、D1 を使う Worker をデプロイできるかは確かめていません。権限不足で失敗した場合は、「[1. Cloudflare の API トークンを作成する](#1-cloudflare-の-api-トークンを作成する)」のとおりログに出た API のパスを確認し、D1 の権限だけを足してください。テーブルの作成と閲覧数の追加はこのトークンでは行わないので、そのための権限は要りません。

## microCMS の Webhook

microCMS で記事を公開・更新・公開終了・削除すると、microCMS が GitHub の API を呼んでこのワークフローを起動します。microCMS の Webhook のうち「GitHub Actions」との連携を使い、GitHub 側では `repository_dispatch` イベントとして受け取ります。

- イベント名は `microcms-content-changed` です。`deploy.yml` で `repository_dispatch` の `types` に書いた文字列と同じにします。
- `repository_dispatch` で起動するのは、`main`（デフォルトブランチ）にある `deploy.yml` だけです。`repository_dispatch` を加えた `deploy.yml` が `main` に入ってから設定してください。

### 1. GitHub のトークンを作成する

microCMS に渡すトークンを、fine-grained personal access token で作ります。対象はこのリポジトリだけに絞ります。

1. GitHub の **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token** を開く。
2. **Repository access** で **Only select repositories** を選び、`e-sp9/portfolio` だけを選ぶ。
3. **Permissions** の **Repository permissions** で、**Contents** を **Read and write** にする。**Metadata** の **Read-only** は自動で付く。ほかは **No access** のままにする。
4. **Expiration** に有効期限を設定する。
5. トークンを作成し、表示された値をコピーする（一度しか表示されません）。

- Contents の Read and write は、`repository_dispatch` を送る API（`POST /repos/{owner}/{repo}/dispatches`）に必要な最小の権限です。
- この権限があると、リポジトリへの push もできます。トークンは microCMS の Webhook の設定にだけ置き、ほかの場所に保存しないでください。
- classic のトークンは、自分のすべてのリポジトリに権限が及ぶ `repo` スコープが必要になるので使いません。

### 2. microCMS に Webhook を追加する

項目名は [microCMS のドキュメント](https://document.microcms.io/manual/webhook-setting) に合わせています。画面の表記と違うときは、ドキュメントで確かめてください。

1. microCMS の管理画面で `blogs` API を開き、**API設定 → Webhook** を開く。
2. **追加** から **GitHub Actions** を選ぶ。
3. 次のとおり入力する。

   | 項目 | 値 |
   | --- | --- |
   | GitHubトークン | 手順1で作成したトークン |
   | リポジトリのユーザー名 | `e-sp9` |
   | リポジトリ名 | `portfolio` |
   | トリガーイベント名 | `microcms-content-changed` |

4. 通知タイミングは、次の3つだけにチェックを入れる。

   | 通知タイミング | `/blog` への反映 |
   | --- | --- |
   | コンテンツの公開時・更新時 | 公開した記事、更新した記事を出す（予約公開を含む） |
   | コンテンツの公開終了時 | 公開をやめた記事を外す |
   | 公開中コンテンツの削除時 | 削除した記事を外す |

   下書きの保存や、公開していない記事の削除では、サイトに出る記事が変わらないので、チェックを入れません。
5. 保存する。

### 3. 動作を確かめる

1. microCMS で、公開中の記事を1件更新する。
2. GitHub の **Actions → Deploy** に、`repository_dispatch` で起動した実行が出ることを確かめる。

### 4. works と profile を用意する

/work と、トップの SKILLS・CAREER・WORK・MAKING・WRITING（ほかのサイトの記事）は、ビルドのときに microCMS の `works` API と `profile` API から読みます。この2つの API を読むコードを `main` に入れる前に、次の1〜5を済ませてください。API がないか、`profile` が公開されていないと、ビルドが失敗してデプロイが毎回止まります。記事を更新しても `/blog` に出なくなります。

1. 管理画面で API を2つ作る。「APIスキーマを定義」の画面で「ファイルインポートする場合はこちらから」を選び、スキーマのファイルを読み込みます。

   | API名 | エンドポイント | 型 | スキーマのファイル |
   | --- | --- | --- | --- |
   | 事例（WORK） | `works` | リスト形式 | `cms/schema/works.json` |
   | プロフィール | `profile` | オブジェクト形式 | `cms/schema/profile.json` |

2. 本番用のキー（Secret と手元の `.env` の `MICROCMS_API_KEY`）の権限を確かめる。サイドバーの「○個のAPIキー」からキーを開き、GET だけを付けます。「下書きコンテンツの全取得」と「公開終了コンテンツの全取得」は付けません。付いていると、一度も公開していない下書きや、公開を終えたコンテンツまで、ビルドが読めるようになります。一度も公開していない事例はビルドが外しますが、公開を終えた事例は見分けられず、サイトに出ます。POST・PUT・PATCH・DELETE も付けません。デフォルト権限に GET があれば、新しい API も GET できます。API ごとの個別権限にしているなら、`works` と `profile` にも GET だけを付けます。
3. ポートフォリオPM が、片田さんの許可を取ってから、`cms/seed/` の中身を API で入れて公開の状態にする。`works.json` は1件ずつ `PUT /api/v1/works/<id>`（`id` を除いた残りが本文）で、`profile.json` は `PATCH /api/v1/profile` の本文です。書き込みには本番用とは別に、`works` の PUT と `profile` の PATCH だけを付けたキーを使います。
4. 中身がまだない `profile` に PATCH できなかったときは、片田さんが管理画面で `profile` を一度保存してから、ポートフォリオPM がもう一度入れる。
5. 本番用のキーで読めることを確かめる。`.env` に本番用のキーがある手元で `bun ./cms/check.ts` を実行し、事例の件数と ID、パネルの件数が出ることと、最後の行が `The same as cms/seed/.` であることを確かめます。エラーが出たら、下の「困ったとき」を見てください。

`works` か `profile` を読めないときや、読んだ値がサイトに出せない形のとき（必須の項目が空、リンクが `http(s)` でない、コンテンツIDに英大文字や `_` がある、コンテンツIDが `404` か `index`、事例の一覧が途中までしか取れないなど）は、ビルドが失敗してデプロイしません。本番は前回のデプロイのまま残ります。コードに中身の写しを持たせて、それでビルドを続けることはしません。写しは microCMS より古くなるので、それでデプロイすると、microCMS で直したり外したりした中身が本番に戻るためです。事例が0件のときはビルドを止めず、トップの WORK と `/work` に「まだありません。」と出します。

### 5. works と profile にも Webhook を足す

`works` と `profile` を更新したときもデプロイが起動するように、それぞれの API に `blogs` と同じ Webhook を足します。Webhook は API ごとの設定なので、`blogs` に足したものだけでは、`works` と `profile` を更新してもデプロイは起動しません。

1. microCMS の管理画面で `works` API を開き、**API設定 → Webhook** を開く。
2. **追加** から **GitHub Actions** を選び、手順2の表と同じ値を入れる。GitHubトークンは手順1で作ったものを使い、トリガーイベント名は `microcms-content-changed` にします。
3. 通知タイミングは `blogs` と同じ3つ（コンテンツの公開時・更新時、コンテンツの公開終了時、公開中コンテンツの削除時）にチェックを入れて、保存する。
4. `profile` API でも 1〜3 を行う。
5. `works` と `profile` で、公開中のコンテンツをそれぞれ1件更新し、**Actions → Deploy** に `repository_dispatch` で起動した実行が出ることを確かめる。

### 困ったとき

| 症状 | 直し方 |
| --- | --- |
| 記事を更新しても Deploy が起動しない | `main` の `deploy.yml` に `repository_dispatch` があるか、トリガーイベント名が `microcms-content-changed` と一致しているか、トークンの期限が切れていないかを確かめる |
| ビルドのステップが `Missing MICROCMS_...` で失敗する | GitHub に microCMS の Secret が登録されているかを確かめる |
| ビルドのステップが `microCMS answered 401` などで失敗する | Secret のサービスドメインと API キーの値を確かめる。本番の `/blog` は前回のデプロイのまま |
| カテゴリやタグの名前を変えても `/blog` に反映されない | カテゴリやタグを別の API で管理している場合、その変更ではこの Webhook は動かない。**Run workflow** から手動で実行する |
| `works` か `profile` を更新しても Deploy が起動しない | その API に Webhook があるかを確かめる。Webhook は API ごとの設定（手順5） |
| ビルドのステップが `microCMS answered 404 for /works`（または `/profile`）で失敗する | エンドポイントが `works` と `profile` になっているか、コンテンツが公開されているか、`MICROCMS_API_KEY` で2つの API を GET できるかを確かめる（手順4）。本番は前回のデプロイのまま |
| ビルドのステップが `/profile has never been published` で失敗する | 管理画面で `profile` を公開する。本番は前回のデプロイのまま |
| ビルドのステップが `microCMS listed 1 of the 2 contents of /works` や `/works changed while it was being read` で失敗する | 読んでいる途中に事例が増えたり減ったりすると出る。**Run workflow** から実行し直す。本番は前回のデプロイのまま |
| ビルドのステップが `/profile skills[2] has no level between 0 and 100.` のように、API と項目の名前を出して失敗する | エラーに出た API と項目の値を microCMS で直して公開する。本番は前回のデプロイのまま |
| 公開していない事例や、公開を終えた中身がサイトに出る | 本番用のキーから「下書きコンテンツの全取得」と「公開終了コンテンツの全取得」を外す（手順4） |

## 注意

- トークンの値をリポジトリ、ワークフロー、`.env` に書かないでください。ワークフローは Secret を参照するだけです。
- Cloudflare のトークンを作り直したときは、GitHub の Secret を上書きし、古いトークンを Cloudflare 側で削除してください。
- microCMS に渡した GitHub のトークンの期限が切れると、記事を更新してもデプロイが起動しなくなります。トークンを作り直して microCMS の Webhook の設定を上書きし、古いトークンを GitHub 側で削除してください。

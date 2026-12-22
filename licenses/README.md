# 同梱している外部の部品

取得日：2026-12-22。SHA-256 は、この公開フォルダに置いたファイル（加工したものは加工後）の値。

| 置いた場所 | 中身と版 | 入手元 | 使用条件 |
|---|---|---|---|
| `vendor/fflate/fflate.js` | fflate 0.8.4 の `esm/browser.js`（加工なし） | https://registry.npmjs.org/fflate/-/fflate-0.8.4.tgz | MIT（`vendor/fflate/LICENSE.txt`） |
| `fonts/STIXTwoMath-Regular.woff2` | STIX Two Math、版 v2.13b171 の `fonts/static_otf_woff2/`（加工なし） | https://github.com/stipub/stixfonts | SIL OFL 1.1（`OFL-STIXTwoMath.txt`）。予約された名前「TM Math」があるが、加工していない |
| `fonts/KleeOne-Regular-sample.ttf` | Klee One Regular（版 1.100）から見本の文章の字を抜き出したもの | https://github.com/google/fonts/tree/main/ofl/kleeone | SIL OFL 1.1（`OFL-KleeOne.txt`）。予約された名前の指定なし |
| `fonts/BIZUDPGothic-Regular-sample.ttf` | BIZ UDPGothic Regular（版 1.051）から同じく抜き出し | https://github.com/google/fonts/tree/main/ofl/bizudpgothic | SIL OFL 1.1（`OFL-BIZUDPGothic.txt`）。予約された名前の指定なし |
| `fonts/DejaVuSans-sample.ttf` | DejaVu Sans（版 2.35）から同じく抜き出し（日本語の字は元から無い） | https://dejavu-fonts.github.io/ （ファイルは matplotlib 3.11.2 に同梱のもの） | Bitstream Vera 系の許諾（`LICENSE-DejaVu.txt`）。加工した版の名前に「Bitstream」「Vera」を使わない条件があり、「DejaVu Sans」は当てはまらない |

抜き出した字：`proto/font_sample.txt` の字、ASCII、ひらがな・カタカナの全部（書体に無い字は入らない）。

## SHA-256

| ファイル | 置いたもの | 元のファイル（抜き出し・展開の前） |
|---|---|---|
| fflate.js | `5b481cfde32ce03ade6f88e8be3561ffacb56962ae4451da4506b0ed3a6c378c` | 配布物（tgz）の integrity `sha512-31zLjOeUJqsPvFbeH42HtJbWsD1yuoqmx8qkBr34rC7FbWbN8R8wdFydoXLcT2zM+LjOdXZxUQ6e7lcub5vuoQ==`（照合して一致） |
| STIXTwoMath-Regular.woff2 | `094191335def3f0452c81ec0713cfc2f29bb6af8cecbf79b60881fbf2db97562` | 同じ（git の blob `3b97c9c897e5f52c544eaf4e89ebb15c4f2c1c22` と一致） |
| KleeOne-Regular-sample.ttf | `aff1f1cad82cf255eaf8fe0cf15089c73c4a00be36187b4f7533cc24904b2ee8` | `bf4063f030cc2ae6adf0a11424a1888e5c0eb4438f1f6d02f52294af868e9b3a`（git の blob と一致） |
| BIZUDPGothic-Regular-sample.ttf | `01adf8e2d2b828d9fec6092b68022108d5c2cfa7a413a02be11bb9d965fa8c3a` | `258d7156c165f2ff774b6efee637c22c3b950de0d8a10e501137061bc8085d01`（git の blob と一致） |
| DejaVuSans-sample.ttf | `c75e8de7a12b939b22a97e54994ac15cc4528c90915de52986535075ab1dccab` | `3fdf69cabf06049ea70a00b5919340e2ce1e6d02b0cc3c4b44fb6801bd1e0d22`（配布元のハッシュとは未照合） |

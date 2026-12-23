# 同梱している外部の部品

取得日：2026-12-22（下の `.woff` の3つは 2026-12-23）。SHA-256 は、この公開フォルダに置いたファイル（加工したものは加工後）の値。

| 置いた場所 | 中身と版 | 入手元 | 使用条件 |
|---|---|---|---|
| `vendor/fflate/fflate.js` | fflate 0.8.4 の `esm/browser.js`（加工なし） | https://registry.npmjs.org/fflate/-/fflate-0.8.4.tgz | MIT（`vendor/fflate/LICENSE.txt`） |
| `fonts/STIXTwoMath-Regular.woff2` | STIX Two Math、版 v2.13b171 の `fonts/static_otf_woff2/`（加工なし） | https://github.com/stipub/stixfonts | SIL OFL 1.1（`OFL-STIXTwoMath.txt`）。予約された名前「TM Math」があるが、加工していない |
| `fonts/KleeOne-Regular.woff` | Klee One Regular（版 1.100）の全部の字 | https://github.com/google/fonts/tree/main/ofl/kleeone | SIL OFL 1.1（`OFL-KleeOne.txt`）。予約された名前の指定なし |
| `fonts/BIZUDPGothic-Regular.woff` | BIZ UDPGothic Regular（版 1.051）の全部の字 | https://github.com/google/fonts/tree/main/ofl/bizudpgothic | SIL OFL 1.1（`OFL-BIZUDPGothic.txt`）。予約された名前の指定なし |
| `fonts/DejaVuSans.woff` | DejaVu Sans（版 2.35）の全部の字 | https://dejavu-fonts.github.io/ （ファイルは matplotlib 3.11.2 に同梱のもの） | Bitstream Vera 系の許諾（`LICENSE-DejaVu.txt`） |

全部の字の3つ（`.woff`、取得日 2026-12-23）の加工は、**形式の変換だけ**（fontTools の `flavor="woff"` で TTF を WOFF にした）。字の抜き出し・書き換え・名前の変更はしていない（書体の中の表が元と1バイトも違わないことを確かめた）。アプリの中では `App …` という呼び名で読み込むが、ファイルの中の名前は元のまま。

## SHA-256

| ファイル | 置いたもの | 元のファイル（抜き出し・展開の前） |
|---|---|---|
| fflate.js | `5b481cfde32ce03ade6f88e8be3561ffacb56962ae4451da4506b0ed3a6c378c` | 配布物（tgz）の integrity `sha512-31zLjOeUJqsPvFbeH42HtJbWsD1yuoqmx8qkBr34rC7FbWbN8R8wdFydoXLcT2zM+LjOdXZxUQ6e7lcub5vuoQ==`（照合して一致） |
| STIXTwoMath-Regular.woff2 | `094191335def3f0452c81ec0713cfc2f29bb6af8cecbf79b60881fbf2db97562` | 同じ（git の blob `3b97c9c897e5f52c544eaf4e89ebb15c4f2c1c22` と一致） |
| KleeOne-Regular.woff | `5251b84dfa8f56fd6c4c3f943dce29091fb1594c860877469dc6c953370095f5` | `bf4063f030cc2ae6adf0a11424a1888e5c0eb4438f1f6d02f52294af868e9b3a`（git の blob `106bd3dbcfb24f7c971b761d63223b37104d4b6f` と一致） |
| BIZUDPGothic-Regular.woff | `f8cb16c3ad3749829ffd5196e4f2ee790b46494c4111fc7116b638255bdfecf9` | `258d7156c165f2ff774b6efee637c22c3b950de0d8a10e501137061bc8085d01`（git の blob `0753da0963c2fa25c5b5990d13f51842cb34e50d` と一致） |
| DejaVuSans.woff | `83ba4e607578ea92de1a582c12872636c5c7bd13caecc8f7f44bf5a02804f61a` | `3fdf69cabf06049ea70a00b5919340e2ce1e6d02b0cc3c4b44fb6801bd1e0d22`（配布元のハッシュとは未照合） |

# 中八 3D 美术素材来源（全部 CC0 1.0）

## 球台 PBR 贴图

来自 [Poly Haven](https://polyhaven.com/)（CC0 1.0，无需署名）：

| 文件 | 来源 | 用途 |
| --- | --- | --- |
| `wood_diff.jpg` | [Roséwood Veneer 1](https://polyhaven.com/a/rosewood_veneer1) | 球台木框 / 库边底色 |
| `wood_rough.jpg` | 同上 | 木框粗糙度 |
| `wood_v_diff.jpg` | 同上 | 木框竖向贴图 |
| `cloth_diff.jpg` | [Terry Cloth](https://polyhaven.com/a/terry_cloth) | 台呢底色 |
| `cloth_nor.jpg` | 同上 | 台呢法线 |
| `cloth_rough.jpg` | 同上 | 台呢粗糙度 |

压缩：原图缩到 512px 左右、JPEG 有损压缩后随代码打包，原始下载保留在工作区 `.scratch/pool3d/src_assets/`。

## 音效

见 [`audio/CREDITS.md`](audio/CREDITS.md)：6 个 Freesound CC0 1.0 真实台球采样（cue / clack / rail / drop / pot / brk）。

球面、号码与花色由 `billiards-world.ts` 用 CanvasTexture 程序化生成，不依赖外部图片。

# 真实照片 fixture

`verify-pipeline.mjs` 的场景，深度值是手写的，**按定义就是对的**。而这个项目里真正出过的问题，全都是深度模型对真实照片判断错误——章鱼的暗色眼睛被读成远景、草莓的阴影边缘被划进背景层。这类失败在合成测试里**不可能存在**：为了复现「分层错位」试了八次全部失败，原因就在这里。

所以这套 fixture 存的是**真实照片 + 模型给出的真实深度**。

## 加一张照片

1. 跑 `npm run dev`，上传照片，等真实深度出来（不是启发式预览）
2. 点右下角**「导出诊断包」**，会下载三个带时间戳的文件
3. 新建 `verification/fixtures/<名字>/`，把三个文件去掉时间戳后缀放进去：

```
verification/fixtures/octopus/
  photo.png     工作分辨率的 RGBA 照片
  depth.f32     模型原始输出，Float32，width*height，行优先
  meta.json     { width, height, note, capturedWith }
```

4. 在 `meta.json` 的 `note` 里写清楚**这张图是用来盯什么的**，例如
   `"暗色眼睛被判成远景 —— P10 的复现件"`。将来某条断言红了，这句话决定了排查要花五分钟还是两小时。
5. 建基线：`node verification/visual-regression.mjs <名字>`
6. 检查 `verification/outputs/<名字>/` 里的 depth.png 与五个视角，确认基线是**你愿意作为标准的样子**，再提交

## 为什么深度要缓存

在套件里跑模型意味着 100MB 下载、每个 fixture 几秒钟，以及一个**会动的输入**——换模型或换 dtype 会同时改掉所有基线，正好把这次改动该暴露的问题盖住。

缓存把模型的答案钉死，套件量的是「管线拿着这个答案做了什么」。换深度模型于是成为一个明确动作：重新抓取、逐张看 diff、提交。

## 该收哪些照片

按**失败分类**收，不是按好看程度。每一类至少一张：

| 类别 | 盯的是什么 |
|---|---|
| 暗部细节（眼睛、阴影、黑色物体） | 「暗 = 远」偏差，孤岛修复 |
| 细长结构（栏杆、树枝、头发、线缆） | 裁切与补全带在细结构上的表现 |
| 玻璃 / 反光 / 水面 | 深度模型在这类表面上没有正确答案 |
| 重复纹理（碎石、树叶、砖墙） | PatchMatch 的主场，不该误判去上重模型 |
| 人脸 / 文字 / 招牌 | 不重复的粗尺度结构，必须走生成式 |
| 大面积平滑渐变（天空、影棚背景） | 分层不该在没有内容的地方浪费层 |
| 明显前后景（人像、静物） | 主路径，最常见的真实用例 |

## `_selftest` 是什么

唯一一个**合成**的 fixture，由 `make-selftest-fixture.mjs` 生成，用来验证工具链本身（fixture 读写、CPU 光栅化、反投影恒等性、指标、基线往返）。它的深度也是手写的，所以**和 verify-pipeline 有同样的盲区，不能当真实样本用**。

它存在的意义是：真实照片跑挂时，你能立刻分清是照片的问题还是套件的问题。

## 多模型深度变体

同一张照片可以带多份深度：`depth-<模型>.f32`（由 `depth-service/export_fixtures.py` 或 `verification/export-browser-depth.mjs` 写入）。`lib/fixtures.mjs` 把每份展开成独立的 fixture `<名字>@<模型>`，基线与输出都按这个全名存放。

```bash
node verification/visual-regression.mjs octopus        # 这张图的全部深度变体
node verification/visual-regression.mjs @moge2         # 某个模型的全部图
node verification/compare-depth-models.mjs             # 汇总表 + outputs/depth-comparison.html
```

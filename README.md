# Fredepth

## 云端研究测试部署

公网研究测试站点：https://fredepth.freclcly.cn/ 。采用 Oracle VPS + 独立 Modal 应用 `fredepth-gpu`（L4）；云端模式会把图片经 VPS 发送至 Modal。本 README 下方的“图片不离开本机”描述仅适用于本地模式。

云端构建使用 `VITE_DEPLOYMENT=cloud npm run build`（PowerShell 先设置环境变量）。任务通过 `/gpu/jobs` 异步提交、轮询及下载，保留本地 `/gpu/splat` 接口。上传与配额、Cookie 隔离和临时结果清理由 `deploy/cloud/web.py` 实现。部署配置和测试在 `deploy/cloud/`；Windows VPS 管理入口及完整使用说明在 `D:\OracleVPS\Fredepth`。

SHARP 仅供非商业科学研究/学术开发，不因免费开放而自动允许产品运营。首次部署采用部署分支工作区打包上线；线上版本的来源和部署包校验记录保存在 VPS `/home/ubuntu/fredepth/source-version.json`。提交或推送 GitHub 不会自动更新 VPS 或 Modal，二者需要分别发布。


上传一张照片，得到可信的 3D 视差。全程在本机推理，图片不会离开这台电脑。

两条渲染路径，自动选择：

```text
主路径（有 NVIDIA 显卡 + 本地 GPU 服务）
photo -> 本地服务：MoGe-2 估计 FOV -> SHARP 单图 3D 高斯 -> 浏览器 Spark 渲染 -> 预设运镜 / 录制循环

回退（没有 GPU 服务，或 SHARP 失败）
photo -> 浏览器 Depth Anything -> 条件化 -> N 层 LDI + 补全 -> 透视反投影 -> 预设运镜 / 录制循环
```

两条路径共用同一个相机系统（`ParallaxRig`）、运镜预设和循环录制。回退从不静默：HUD 第一行写明当前渲染方式，状态栏写明没用上 SHARP 的原因。为什么换成 SHARP，见 [第 1 步](docs/深度模型对比-第1步.md) 和 [第 2 步](docs/LDI-vs-SHARP-第2步.md)。

状态：

```text
pending-validation
```

## 运行

首次准备：

```bash
npm install
cd depth-service && uv sync
```

之后双击根目录 **`start-server.bat`**：后台启动前端（Vite，`http://127.0.0.1:5180/`）和本地 GPU 服务（`http://127.0.0.1:8767/`，前端经 `/gpu` 代理访问；不用 8765，那是 Pulse_Radar 登录自启占用的端口），两者都就绪后自动打开浏览器。重复双击会复用已在运行的进程。双击 **`stop-server.bat`** 停止，只结束本项目启动的进程。日志在 `.local-server/`。

- GPU 服务启动后在后台预热 MoGe-2 + SHARP（约 30 秒、常驻约 5GB 显存），之后每张图约 5–7 秒出结果。SHARP 权重 2.6GB，首次运行自动下载。
- 只启动前端（`npm run dev`）也能用：探测不到 GPU 服务时自动走浏览器 LDI。
- 「高级设置 → 渲染方式」可以强制选 SHARP 或 LDI。LDI 的调试视图（深度图、分层、裁切 mask）只在 LDI 下生效。
- **许可**：SHARP 与 Depth Pro 的权重是 Apple 研究许可，**仅限非商用**。商用请把渲染方式固定为 LDI 并使用 Depth Anything V2 Small（Apache-2.0）。

**LDI vs SHARP 对比页**：`http://127.0.0.1:5180/compare.html`。左边是本项目的 LDI 管线，右边是 SHARP 单图 3D 高斯（Spark 渲染），共用同一个相机。需要先生成 splat：`cd depth-service && .venv/Scripts/python export_splats.py`。结论见 [docs/LDI-vs-SHARP-第2步.md](docs/LDI-vs-SHARP-第2步.md)。

## LDI 回退路径怎么工作

以下描述的是早期双层版本，当前 LDI 架构以 [docs/项目架构总览.md](docs/项目架构总览.md) 为准。

1. **深度**：Depth Anything V2 Small，通过 Transformers.js 在浏览器里跑（WebGPU 优先，wasm 兜底）。输出是相对逆深度。
2. **条件化**：百分位归一化 + 可分离双边滤波。去噪声，保边缘。
3. **双层 LDI**：背景层把前景从深度图里侵蚀掉、平滑成面片，并用周围背景色推填；前景层保留原图，在深度断裂处裁三角形。裁出的洞由背景层填补——这是 v1 缺的一步，也是它视差看起来廉价的主要原因。
4. **反投影**：顶点着色器按 `Z = 1/(d*(1/zNear - 1/zFar) + 1/zFar)` 重建视距，并按 `x = (u-0.5)*2*tan(fovX/2)*Z` 展开。相机回到原点时逐像素还原原照片。
5. **运动**：相机在原点附近小幅移动并注视深度预算内的一个支点，近处和远处朝相反方向滑动。

## 控制

| 控件 | 作用 | 代价 |
|---|---|---|
| 立体强度 | 近远平面的间距 | 实时 |
| 透视视野 | 反投影用的参考 FOV，越大透视越夸张 | 实时 |
| 运动方式 | 自动摆动 / 跟随鼠标 / 手动拖拽 | 实时 |
| 运动幅度、速度 | 相机摆幅与频率 | 实时 |
| 边缘裁切 | 多大的视差跳变会切断三角形 | 重建 |
| 遮挡补全 | 背景层补全带宽度的倍率 | 重建 |
| 深度平滑 | 双边滤波强度 | 重建 |
| 解析质量 | 512 / 768 / 1024 px 工作分辨率 | 重新推理 |
| 只看背景层 | 单独检查合成出来的背景 | 实时 |
| 显示深度图 | 用灰度显示视差 | 实时 |

## 界面语言

默认英语。右上角下拉框可切换 English / 简体中文 / 日本語 / 한국어 / Español / Français / Deutsch / العربية，切换即时生效、不会丢掉当前场景；选择记在浏览器里，首页和对比页共用。阿拉伯语从右到左显示，整页镜像：样式表只用逻辑属性（`margin-inline-start`、`border-inline-end` 等），不要再写 `left` / `right`。

文案都在 `src/i18n/locales/<语言>.js`，`en.js` 是基准，缺的键自动回退英语。新增语言：复制 `en.js` 翻译后，在 `src/i18n/index.js` 的 `LANGUAGES` 里登记一行（从右到左的语言加 `dir: 'rtl'`）。控制台日志和诊断输出不翻译。

## 结构

```text
src/
├─ app/createApp.js            应用编排、两段式加载
├─ camera/ParallaxRig.js       相机运动
├─ config/settings.js          参数与质量预设
├─ depth/
│  ├─ DepthAnythingEstimator.js  真实模型
│  ├─ HeuristicDepthEstimator.js 即时预览用的启发式深度
│  ├─ prepareDepth.js            百分位归一化 + 双边滤波
│  └─ buildLayerData.js          背景层侵蚀与推填
├─ scene/
│  ├─ LdiScene.js              双层场景
│  └─ buildLdiGeometry.js      网格与深度断裂裁切
├─ shaders/ldi.glsl.js         透视反投影
├─ i18n/                       界面多语言（index.js + locales/）
└─ ui/createInterface.js       覆盖层 UI

legacy/                        v1 的点云 / Scatter / 手绘分层，仅存档
verification/verify-pipeline.mjs  管线数值验证
docs/V2_CHANGES.md             v1 为什么效果差，v2 改了什么
```

## 验证

```bash
node verification/verify-pipeline.mjs
node verification/visual-regression.mjs        # 真实照片 × 深度模型
node verification/compare-depth-models.mjs     # 模型对比表 + HTML 对比页
node verification/capture-ldi-vs-sharp.mjs     # 无头 Chrome 抓 LDI vs SHARP 对比图
```

> 本 README 的「它怎么工作」「结构」两节描述的是早期双层版本；当前架构以 [docs/项目架构总览.md](docs/项目架构总览.md) 为准。

检查深度边缘保留、噪声去除、背景层侵蚀与重绘、三角形裁切范围、反投影恒等性，以及补全带是否覆盖最坏情况的遮挡间隙。

## 已知限制

- 遮挡补全是颜色推填，不是 inpainting 模型。机位摆幅超过设计预算时会看到涂抹。
- `MAX_EXCURSION`（相机摆幅上限）和 `resolveFillRadius`（补全带宽）互相约束，改一个必须改另一个。
- 相对深度非度量，"立体强度"是观感参数，不是真实尺度。

## 许可

依赖与模型许可见 `docs/MODEL_LICENSE_AUDIT.md`。

# Image to Spatial Scene

上传一张照片，得到可信的 3D 视差。全程在浏览器本地推理，图片不上传到任何服务。

```text
photo -> monocular depth -> conditioned disparity -> two-layer LDI -> true perspective unprojection -> parallax
```

状态：

```text
pending-validation
```

## 运行

```bash
npm install
npm run dev
```

打开 Vite 打印的地址。首次使用真实深度需要下载约 50MB 的模型权重，之后走浏览器缓存。

## 它怎么工作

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
└─ ui/createInterface.js       覆盖层 UI

legacy/                        v1 的点云 / Scatter / 手绘分层，仅存档
verification/verify-pipeline.mjs  管线数值验证
docs/V2_CHANGES.md             v1 为什么效果差，v2 改了什么
```

## 验证

```bash
node verification/verify-pipeline.mjs
```

检查深度边缘保留、噪声去除、背景层侵蚀与重绘、三角形裁切范围、反投影恒等性，以及补全带是否覆盖最坏情况的遮挡间隙。

## 已知限制

- 遮挡补全是颜色推填，不是 inpainting 模型。机位摆幅超过设计预算时会看到涂抹。
- `MAX_EXCURSION`（相机摆幅上限）和 `resolveFillRadius`（补全带宽）互相约束，改一个必须改另一个。
- 相对深度非度量，"立体强度"是观感参数，不是真实尺度。

## 许可

依赖与模型许可见 `docs/MODEL_LICENSE_AUDIT.md`。

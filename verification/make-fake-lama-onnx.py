#!/usr/bin/env python3
"""生成一个假的 LaMa ONNX，用来自测 verify-lama-onnx.mjs 本身。

    pip install onnx
    python verification/make-fake-lama-onnx.py
    node verification/verify-lama-onnx.mjs /tmp/fake_lama.onnx <image.png> <mask.png>

它不做任何 inpainting，只把 mask 区域涂成一个固定灰度：

    output = image * (1 - mask) + mask * 0.15

所以正确的结果是可以逐像素预言的：mask 内应为 round(0.15 * 255) = 38，
mask 外应与原图完全一致。用它可以把「脚本自己有 bug」和「模型假设不对」区分开——
不然拿到真权重跑出一坨糊的时候，你没法判断该改哪边。

签名按 verify-lama-onnx.mjs 的假设构造：
    image  [1,3,512,512] float32，[0,1]
    mask   [1,1,512,512] float32，1 = 待填充
    output [1,3,512,512] float32，[0,1]

真实 LaMa 导出未必是这个签名——那正是验证脚本要打印出来给你看的东西。
"""

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

SIDE = 512
OUT = "/tmp/fake_lama.onnx"

image = helper.make_tensor_value_info("image", TensorProto.FLOAT, [1, 3, SIDE, SIDE])
mask = helper.make_tensor_value_info("mask", TensorProto.FLOAT, [1, 1, SIDE, SIDE])
output = helper.make_tensor_value_info("output", TensorProto.FLOAT, [1, 3, SIDE, SIDE])

one = numpy_helper.from_array(np.array([1.0], dtype=np.float32), "one")
fill = numpy_helper.from_array(np.array([0.15], dtype=np.float32), "fillcolour")

nodes = [
    helper.make_node("Sub", ["one", "mask"], ["keep"]),
    helper.make_node("Mul", ["image", "keep"], ["kept"]),
    helper.make_node("Mul", ["mask", "fillcolour"], ["painted"]),
    helper.make_node("Add", ["kept", "painted"], ["output"]),
]

graph = helper.make_graph(nodes, "fake_lama", [image, mask], [output], [one, fill])
model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)])
model.ir_version = 9

onnx.checker.check_model(model)
onnx.save(model, OUT)
print(f"wrote {OUT}")
print("期望结果: mask 内 = (38,38,38)，mask 外 = 原图像素")

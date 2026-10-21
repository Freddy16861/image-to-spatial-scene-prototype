#!/usr/bin/env python3
"""Static ONNX preflight for onnxruntime-web WebGPU.

This is a necessary check, not a sufficient one. A static operator pass does
not prove the model can actually run in WebGPU; shape-specific kernel failures
can still happen at runtime.

Usage:
    python verification/check-onnx-webgpu.py <model.onnx>
"""

import collections
import hashlib
import os
import sys

try:
    import onnx
except ImportError:
    print("Missing dependency. Run: pip install onnx")
    sys.exit(1)


# Taken from onnxruntime-web WebGPU operator documentation. Update when ORT is
# upgraded. Graph-only ops are handled by ORT graph construction or CPU-side
# shape plumbing and are not treated as missing GPU kernels here.
WEBGPU_OPS = {
    "Abs", "Acos", "Acosh", "Add", "ArgMax", "ArgMin", "Asin", "Asinh", "Atan", "Atanh",
    "Attention", "AveragePool", "BatchNormalization", "BiasAdd", "BiasSplitGelu", "Cast",
    "Ceil", "Clip", "Concat", "Conv", "ConvTranspose", "Cos", "Cosh", "CumSum",
    "DepthToSpace", "DequantizeLinear", "Div", "Einsum", "Elu", "Equal", "Erf", "Exp",
    "Expand", "FastGelu", "Flatten", "Floor", "FusedConv", "Gather", "GatherBlockQuantized",
    "GatherElements", "GatherND", "Gelu", "Gemm", "GlobalAveragePool", "GlobalMaxPool",
    "Greater", "GreaterOrEqual", "GridSample", "GroupQueryAttention", "HardSigmoid", "If",
    "InstanceNormalization", "LayerNormalization", "LeakyRelu", "Less", "LessOrEqual", "Log",
    "MatMul", "MatMulNBits", "MaxPool", "MemcpyFromHost", "MemcpyToHost", "Mul",
    "MultiHeadAttention", "Neg", "Not", "Pad", "Pow", "QuickGelu", "Range", "Reciprocal",
    "ReduceL1", "ReduceL2", "ReduceLogSum", "ReduceLogSumExp", "ReduceMax", "ReduceMean",
    "ReduceMin", "ReduceProd", "ReduceSum", "ReduceSumSquare", "Relu", "Reshape", "Resize",
    "RotaryEmbedding", "ScatterND", "Shape", "Sigmoid", "SimplifiedLayerNormalization", "Sin",
    "Sinh", "SkipLayerNormalization", "SkipSimplifiedLayerNormalization", "Slice", "Softmax",
    "Split", "Sqrt", "Squeeze", "Sub", "Tan", "Tanh", "ThresholdedRelu", "Tile", "Transpose",
    "Unsqueeze", "Where",
}

GRAPH_ONLY_OPS = {"Constant", "ConstantOfShape", "Shape", "Reshape", "Identity", "Size"}

KNOWN_FRAGILE = {
    "Einsum": "often appears in expanded FFT/Fourier subgraphs",
    "Add": "broadcast shapes can fail in WebGPU kernels",
    "Pad": "some modes differ or fail in WebGPU",
    "Resize": "some align_corners/downsample paths are unsupported",
    "ScatterND": "newer kernel with incomplete practical coverage",
    "GridSample": "supported only for specific opsets/modes",
    "If": "control flow is risky and expensive on GPU",
}

ARCHITECTURE_SMELLS = [
    (("Cos", "Sin", "Einsum"), "expanded FFT/Fourier convolution"),
    (("Range", "ConstantOfShape", "NonZero"), "dynamic shape construction"),
    (("Loop", "Scan"), "loop/control-flow subgraph"),
]


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def shape_of(value):
    return [d.dim_value or d.dim_param or "?" for d in value.type.tensor_type.shape.dim]


def dtype_of(value):
    elem = value.type.tensor_type.elem_type
    if not elem:
        return "UNKNOWN"
    return onnx.TensorProto.DataType.Name(elem)


def dynamic_dim_count(values):
    count = 0
    for value in values:
        for dim in value.type.tensor_type.shape.dim:
            if not dim.dim_value:
                count += 1
    return count


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    path = sys.argv[1]
    model = onnx.load(path)
    graph = model.graph

    size = os.path.getsize(path)
    opsets = {(o.domain or "ai.onnx"): o.version for o in model.opset_import}
    ops = collections.Counter(n.op_type for n in graph.node)
    inputs_outputs = list(graph.input) + list(graph.output)

    print(f"\nmodel: {path}")
    print(f"file size: {size} bytes ({size / 1048576:.2f} MiB)")
    print(f"sha256: {file_sha256(path)}")
    print(f"opset: {opsets}")
    print(f"node count: {len(graph.node)}")

    print("\n--- signature ---")
    for value in graph.input:
        print(f"  input  {value.name}: dtype={dtype_of(value)} shape={shape_of(value)}")
    for value in graph.output:
        print(f"  output {value.name}: dtype={dtype_of(value)} shape={shape_of(value)}")
    print(f"dynamic input/output dims: {dynamic_dim_count(inputs_outputs)}")

    unsupported = {
        name: count for name, count in ops.items()
        if name not in WEBGPU_OPS and name not in GRAPH_ONLY_OPS
    }
    fragile = {name: count for name, count in ops.items() if name in KNOWN_FRAGILE}

    print(f"\n--- operator counts ({len(ops)} kinds) ---")
    for name, count in ops.most_common(25):
        mark = "  UNSUPPORTED" if name in unsupported else ("  RISKY" if name in fragile else "")
        print(f"  {name:26} {count:6}{mark}")
    if len(ops) > 25:
        print(f"  ... {len(ops) - 25} more operator kinds omitted")

    print("\n--- risky ops ---")
    if fragile:
        for name in sorted(fragile, key=lambda key: -ops[key]):
            print(f"  {name} x {ops[name]}: {KNOWN_FRAGILE[name]}")
    else:
        print("  none detected from the known-risk list")

    smells = []
    for combo, label in ARCHITECTURE_SMELLS:
        if all(op in ops for op in combo):
            smells.append((combo, label))

    print("\n--- architecture smells ---")
    if smells:
        for combo, label in smells:
            print(f"  {'+'.join(combo)} -> {label}")
    else:
        print("  none detected")

    print("\n--- WebGPU coverage ---")
    if unsupported:
        for name, count in sorted(unsupported.items(), key=lambda kv: -kv[1]):
            print(f"  unsupported: {name} x {count}")
    else:
        print("  all operators are in the static WebGPU/graph-only coverage list")

    print("\n" + "=" * 72)
    print("warning: static operator pass != real WebGPU pass; real runtime validation is required.")
    if unsupported:
        print("conclusion: FAIL")
        sys.exit(1)
    if fragile or smells:
        print("conclusion: needs real run")
    else:
        print("conclusion: PASS")
    print("=" * 72 + "\n")


if __name__ == "__main__":
    main()

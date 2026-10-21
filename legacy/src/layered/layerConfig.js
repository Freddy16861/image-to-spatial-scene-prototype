export const layeredStoreSample = {
  id: 'hardware-store-interior',
  label: 'Hardware store interior',
  imageUrl: '/samples/supermarket.jpg',
  width: 1456,
  height: 1062,
  depthPreset: 'store'
}

export const layeredSceneConfig = {
  sourceWidth: 1456,
  sourceHeight: 1062,
  basePlaneHeight: 3.1,
  layers: [
    {
      id: 'far-background',
      label: 'far background',
      zBias: -1.25,
      opacity: 1,
      blur: 0,
      polygons: [
        [
          [0, 0],
          [1456, 0],
          [1456, 1062],
          [0, 1062]
        ]
      ],
      transform: {
        x: 0,
        y: 0,
        rotationX: 0,
        rotationY: 0,
        scaleX: 1,
        scaleY: 1
      }
    },
    {
      id: 'ceiling',
      label: 'ceiling',
      zBias: -0.92,
      opacity: 1,
      polygons: [
        [
          [238, 0],
          [1456, 0],
          [1456, 330],
          [978, 356],
          [705, 350],
          [226, 198]
        ]
      ],
      transform: {
        x: 0,
        y: 0,
        rotationX: -7,
        rotationY: 0,
        scaleX: 1,
        scaleY: 1
      }
    },
    {
      id: 'floor',
      label: 'floor',
      zBias: 0.72,
      opacity: 1,
      polygons: [
        [
          [0, 681],
          [1456, 626],
          [1456, 1062],
          [0, 1062]
        ],
        [
          [648, 566],
          [840, 555],
          [987, 1062],
          [420, 1062]
        ]
      ],
      transform: {
        x: 0,
        y: 0,
        rotationX: 8,
        rotationY: 0,
        scaleX: 1,
        scaleY: 1
      }
    },
    {
      id: 'left-shelving',
      label: 'left shelving',
      zBias: -0.18,
      opacity: 1,
      thickness: 0.045,
      polygons: [
        [
          [0, 0],
          [707, 0],
          [725, 657],
          [519, 668],
          [432, 603],
          [0, 667]
        ]
      ],
      transform: {
        x: 0,
        y: 0,
        rotationX: 0,
        rotationY: 0,
        scaleX: 1,
        scaleY: 1
      }
    },
    {
      id: 'right-shelving',
      label: 'right shelving',
      zBias: -0.1,
      opacity: 1,
      thickness: 0.045,
      polygons: [
        [
          [962, 201],
          [1456, 176],
          [1456, 724],
          [1110, 726],
          [982, 613]
        ]
      ],
      transform: {
        x: 0,
        y: 0,
        rotationX: 0,
        rotationY: 0,
        scaleX: 1,
        scaleY: 1
      }
    },
    {
      id: 'central-display',
      label: 'central display',
      zBias: 0.3,
      opacity: 1,
      thickness: 0.04,
      polygons: [
        [
          [795, 438],
          [1000, 388],
          [1136, 922],
          [844, 930],
          [774, 626]
        ]
      ],
      transform: {
        x: 0,
        y: 0,
        rotationX: 0,
        rotationY: 0,
        scaleX: 1,
        scaleY: 1
      }
    },
    {
      id: 'foreground-counter',
      label: 'foreground counter',
      zBias: 0.78,
      opacity: 1,
      thickness: 0.045,
      polygons: [
        [
          [83, 555],
          [659, 541],
          [672, 897],
          [440, 956],
          [88, 934]
        ]
      ],
      transform: {
        x: 0,
        y: 0,
        rotationX: 0,
        rotationY: 0,
        scaleX: 1,
        scaleY: 1
      }
    }
  ]
}

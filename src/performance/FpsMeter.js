export class FpsMeter {
  constructor(sampleWindow = 24) {
    this.sampleWindow = sampleWindow
    this.samples = []
    this.average = 0
  }

  update(delta) {
    if (delta <= 0) return this.average

    this.samples.push(1 / delta)
    if (this.samples.length > this.sampleWindow) {
      this.samples.shift()
    }

    const total = this.samples.reduce((sum, value) => sum + value, 0)
    this.average = total / this.samples.length
    return this.average
  }
}

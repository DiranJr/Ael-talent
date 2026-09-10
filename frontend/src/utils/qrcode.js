/**
 * Compact standalone QRCode generator in pure JS
 * Based on standard QR Code model 2 specification (byte mode, ECC Level L/M)
 * Zero external dependencies.
 */

const QRMode = { MODE_8BIT_BYTE: 1 << 2 }
const QRErrorCorrectLevel = { L: 1, M: 0, Q: 3, H: 2 }

class QR8bitByte {
  constructor(data) {
    this.mode = QRMode.MODE_8BIT_BYTE
    this.data = data
    this.parsedData = []
    for (let i = 0; i < data.length; i++) {
      const code = data.charCodeAt(i)
      if (code > 0x10000) {
        this.parsedData.push(
          (code >> 18) | 0xf0,
          ((code >> 12) & 0x3f) | 0x80,
          ((code >> 6) & 0x3f) | 0x80,
          (code & 0x3f) | 0x80
        )
      } else if (code > 0x800) {
        this.parsedData.push((code >> 12) | 0xe0, ((code >> 6) & 0x3f) | 0x80, (code & 0x3f) | 0x80)
      } else if (code > 0x7f) {
        this.parsedData.push((code >> 6) | 0xc0, (code & 0x3f) | 0x80)
      } else {
        this.parsedData.push(code)
      }
    }
  }
  getLength() {
    return this.parsedData.length
  }
  write(buffer) {
    for (let i = 0; i < this.parsedData.length; i++) {
      buffer.put(this.parsedData[i], 8)
    }
  }
}

class QRBitBuffer {
  constructor() {
    this.buffer = []
    this.length = 0
  }
  get(index) {
    const bufIndex = Math.floor(index / 8)
    return ((this.buffer[bufIndex] >>> (7 - (index % 8))) & 1) === 1
  }
  put(num, length) {
    for (let i = 0; i < length; i++) {
      this.putBit(((num >>> (length - i - 1)) & 1) === 1)
    }
  }
  putBit(bit) {
    const bufIndex = Math.floor(this.length / 8)
    if (this.buffer.length <= bufIndex) this.buffer.push(0)
    if (bit) this.buffer[bufIndex] |= 0x80 >>> (this.length % 8)
    this.length++
  }
}

const QRMath = {
  glog(n) {
    if (n < 1) throw new Error(`glog(${n})`)
    return QRMath.LOG_TABLE[n]
  },
  gexp(n) {
    let res = n
    while (res < 0) res += 255
    while (res >= 255) res -= 255
    return QRMath.EXP_TABLE[res]
  },
  EXP_TABLE: new Array(256),
  LOG_TABLE: new Array(256),
}

for (let i = 0; i < 8; i++) QRMath.EXP_TABLE[i] = 1 << i
for (let i = 8; i < 256; i++) {
  QRMath.EXP_TABLE[i] =
    QRMath.EXP_TABLE[i - 4] ^ QRMath.EXP_TABLE[i - 5] ^ QRMath.EXP_TABLE[i - 6] ^ QRMath.EXP_TABLE[i - 8]
}
for (let i = 0; i < 255; i++) QRMath.LOG_TABLE[QRMath.EXP_TABLE[i]] = i

class QRPolynomial {
  constructor(num, shift) {
    if (num.length === undefined) throw new Error(`${num.length}/${shift}`)
    let offset = 0
    while (offset < num.length && num[offset] === 0) offset++
    this.num = new Array(num.length - offset + shift)
    for (let i = 0; i < num.length - offset; i++) this.num[i] = num[i + offset]
    for (let i = num.length - offset; i < this.num.length; i++) this.num[i] = 0
  }
  get(index) {
    return this.num[index]
  }
  getLength() {
    return this.num.length
  }
  multiply(e) {
    const num = new Array(this.getLength() + e.getLength() - 1).fill(0)
    for (let i = 0; i < this.getLength(); i++) {
      for (let j = 0; j < e.getLength(); j++) {
        num[i + j] ^= QRMath.gexp(QRMath.glog(this.get(i)) + QRMath.glog(e.get(j)))
      }
    }
    return new QRPolynomial(num, 0)
  }
  mod(e) {
    if (this.getLength() - e.getLength() < 0) return this
    const ratio = QRMath.glog(this.get(0)) - QRMath.glog(e.get(0))
    const num = new Array(this.getLength())
    for (let i = 0; i < this.getLength(); i++) num[i] = this.get(i)
    for (let i = 0; i < e.getLength(); i++) {
      num[i] ^= QRMath.gexp(QRMath.glog(e.get(i)) + ratio)
    }
    return new QRPolynomial(num, 0).mod(e)
  }
}

const RS_BLOCK_TABLE = [
  // L (up to 10 versions)
  [1, 26, 19],
  [1, 44, 34],
  [1, 70, 55],
  [1, 100, 80],
  [1, 134, 108],
  [2, 86, 68],
  [2, 98, 78],
  [2, 121, 97],
  [2, 146, 116],
  [2, 86, 68, 2, 87, 69],
  // M (up to 10 versions)
  [1, 26, 16],
  [1, 44, 28],
  [1, 70, 44],
  [1, 100, 48],
  [1, 134, 64],
  [2, 86, 43],
  [2, 98, 39],
  [2, 121, 42],
  [2, 146, 36],
  [2, 86, 43, 2, 87, 44],
]

const PATTERN_POSITION_TABLE = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
]

export class QRCodeModel {
  constructor(typeNumber, errorCorrectLevel) {
    this.typeNumber = typeNumber
    this.errorCorrectLevel = errorCorrectLevel
    this.modules = null
    this.moduleCount = 0
    this.dataList = []
  }
  addData(data) {
    this.dataList.push(new QR8bitByte(data))
  }
  isDark(row, col) {
    if (this.modules[row][col] !== null) return this.modules[row][col]
    return false
  }
  getModuleCount() {
    return this.moduleCount
  }
  make() {
    if (this.typeNumber < 1) {
      let typeNumber = 1
      for (; typeNumber < 10; typeNumber++) {
        const rsBlocks = QRCodeModel.getRSBlocks(typeNumber, this.errorCorrectLevel)
        let total = 0
        for (let i = 0; i < rsBlocks.length; i++) total += rsBlocks[i].dataCount
        let dataLength = 0
        for (let i = 0; i < this.dataList.length; i++) dataLength += this.dataList[i].getLength()
        if (dataLength <= total - 3) break
      }
      this.typeNumber = typeNumber
    }
    this.makeImpl(false, this.getBestMaskPattern())
  }
  makeImpl(test, maskPattern) {
    this.moduleCount = this.typeNumber * 4 + 17
    this.modules = new Array(this.moduleCount)
    for (let row = 0; row < this.moduleCount; row++) {
      this.modules[row] = new Array(this.moduleCount).fill(null)
    }
    this.setupPositionProbePattern(0, 0)
    this.setupPositionProbePattern(this.moduleCount - 7, 0)
    this.setupPositionProbePattern(0, this.moduleCount - 7)
    this.setupPositionAdjustPattern()
    this.setupTimingPattern()
    this.setupTypeInfo(test, maskPattern)
    if (this.typeNumber >= 7) this.setupTypeNumber(test)
    const data = QRCodeModel.createData(this.typeNumber, this.errorCorrectLevel, this.dataList)
    this.mapData(data, maskPattern)
  }
  setupPositionProbePattern(row, col) {
    for (let r = -1; r <= 7; r++) {
      if (row + r <= -1 || this.moduleCount <= row + r) continue
      for (let c = -1; c <= 7; c++) {
        if (col + c <= -1 || this.moduleCount <= col + c) continue
        if (
          (0 <= r && r <= 6 && (c === 0 || c === 6)) ||
          (0 <= c && c <= 6 && (r === 0 || r === 6)) ||
          (2 <= r && r <= 4 && 2 <= c && c <= 4)
        ) {
          this.modules[row + r][col + c] = true
        } else {
          this.modules[row + r][col + c] = false
        }
      }
    }
  }
  setupTimingPattern() {
    for (let r = 8; r < this.moduleCount - 8; r++) {
      if (this.modules[r][6] !== null) continue
      this.modules[r][6] = r % 2 === 0
    }
    for (let c = 8; c < this.moduleCount - 8; c++) {
      if (this.modules[6][c] !== null) continue
      this.modules[6][c] = c % 2 === 0
    }
  }
  setupPositionAdjustPattern() {
    const pos = PATTERN_POSITION_TABLE[this.typeNumber] || []
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const row = pos[i]
        const col = pos[j]
        if (this.modules[row][col] !== null) continue
        for (let r = -2; r <= 2; r++) {
          for (let c = -2; c <= 2; c++) {
            if (Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0)) {
              this.modules[row + r][col + c] = true
            } else {
              this.modules[row + r][col + c] = false
            }
          }
        }
      }
    }
  }
  setupTypeInfo(test, maskPattern) {
    const data = (this.errorCorrectLevel << 3) | maskPattern
    const bits = QRCodeModel.getBCHTypeInfo(data)
    for (let i = 0; i < 15; i++) {
      const mod = !test && ((bits >> i) & 1) === 1
      if (i < 6) this.modules[i][8] = mod
      else if (i < 8) this.modules[i + 1][8] = mod
      else this.modules[this.moduleCount - 15 + i][8] = mod
    }
    for (let i = 0; i < 15; i++) {
      const mod = !test && ((bits >> i) & 1) === 1
      if (i < 8) this.modules[8][this.moduleCount - i - 1] = mod
      else if (i < 9) this.modules[8][15 - i - 1 + 1] = mod
      else this.modules[8][15 - i - 1] = mod
    }
    this.modules[this.moduleCount - 8][8] = !test
  }
  setupTypeNumber() {
    // optional for versions >= 7
  }
  mapData(data, maskPattern) {
    let inc = -1
    let row = this.moduleCount - 1
    let bitIndex = 7
    let byteIndex = 0
    const maskFunc = QRCodeModel.getMaskFunction(maskPattern)
    for (let col = this.moduleCount - 1; col > 0; col -= 2) {
      if (col === 6) col--
      while (true) {
        for (let c = 0; c < 2; c++) {
          if (this.modules[row][col - c] === null) {
            let dark = false
            if (byteIndex < data.length) {
              dark = ((data[byteIndex] >>> bitIndex) & 1) === 1
            }
            const mask = maskFunc(row, col - c)
            if (mask) dark = !dark
            this.modules[row][col - c] = dark
            bitIndex--
            if (bitIndex === -1) {
              byteIndex++
              bitIndex = 7
            }
          }
        }
        row += inc
        if (row < 0 || this.moduleCount <= row) {
          row -= inc
          inc = -inc
          break
        }
      }
    }
  }
  getBestMaskPattern() {
    return 0
  }
  static getMaskFunction(maskPattern) {
    switch (maskPattern) {
      case 0:
        return (i, j) => (i + j) % 2 === 0
      case 1:
        return (i, j) => i % 2 === 0
      case 2:
        return (i, j) => j % 3 === 0
      case 3:
        return (i, j) => (i + j) % 3 === 0
      case 4:
        return (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0
      case 5:
        return (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0
      case 6:
        return (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0
      case 7:
        return (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0
      default:
        return () => false
    }
  }
  static getBCHTypeInfo(data) {
    let d = data << 10
    while (QRCodeModel.getBCHDigit(d) - QRCodeModel.getBCHDigit(1335) >= 0) {
      d ^= 1335 << (QRCodeModel.getBCHDigit(d) - QRCodeModel.getBCHDigit(1335))
    }
    return ((data << 10) | d) ^ 21522
  }
  static getBCHDigit(data) {
    let digit = 0
    while (data !== 0) {
      digit++
      data >>>= 1
    }
    return digit
  }
  static getRSBlocks(typeNumber, errorCorrectLevel) {
    const offset = errorCorrectLevel === QRErrorCorrectLevel.L ? 0 : 10
    const info = RS_BLOCK_TABLE[offset + typeNumber - 1]
    const list = []
    for (let i = 0; i < info.length; i += 3) {
      const count = info[i]
      const totalCount = info[i + 1]
      const dataCount = info[i + 2]
      for (let j = 0; j < count; j++) list.push({ totalCount, dataCount })
    }
    return list
  }
  static createData(typeNumber, errorCorrectLevel, dataList) {
    const rsBlocks = QRCodeModel.getRSBlocks(typeNumber, errorCorrectLevel)
    const buffer = new QRBitBuffer()
    for (let i = 0; i < dataList.length; i++) {
      const data = dataList[i]
      buffer.put(data.mode, 4)
      buffer.put(data.getLength(), 8)
      data.write(buffer)
    }
    let totalDataCount = 0
    for (let i = 0; i < rsBlocks.length; i++) totalDataCount += rsBlocks[i].dataCount
    if (buffer.length + 4 <= totalDataCount * 8) buffer.put(0, 4)
    while (buffer.length % 8 !== 0) buffer.putBit(false)
    while (true) {
      if (buffer.length >= totalDataCount * 8) break
      buffer.put(0xec, 8)
      if (buffer.length >= totalDataCount * 8) break
      buffer.put(0x11, 8)
    }
    return QRCodeModel.createBytes(buffer, rsBlocks)
  }
  static createBytes(buffer, rsBlocks) {
    let offset = 0
    let maxDcCount = 0
    let maxEcCount = 0
    const dcdata = new Array(rsBlocks.length)
    const ecdata = new Array(rsBlocks.length)
    for (let r = 0; r < rsBlocks.length; r++) {
      const dcCount = rsBlocks[r].dataCount
      const ecCount = rsBlocks[r].totalCount - dcCount
      maxDcCount = Math.max(maxDcCount, dcCount)
      maxEcCount = Math.max(maxEcCount, ecCount)
      dcdata[r] = new Array(dcCount)
      for (let i = 0; i < dcdata[r].length; i++) {
        dcdata[r][i] = 0xff & buffer.buffer[i + offset]
      }
      offset += dcCount
      const rsPoly = QRCodeModel.getErrorCorrectPolynomial(ecCount)
      const rawPoly = new QRPolynomial(dcdata[r], rsPoly.getLength() - 1)
      const modPoly = rawPoly.mod(rsPoly)
      ecdata[r] = new Array(rsPoly.getLength() - 1)
      for (let i = 0; i < ecdata[r].length; i++) {
        const modIndex = i + modPoly.getLength() - ecdata[r].length
        ecdata[r][i] = modIndex >= 0 ? modPoly.get(modIndex) : 0
      }
    }
    const data = []
    for (let i = 0; i < maxDcCount; i++) {
      for (let r = 0; r < rsBlocks.length; r++) {
        if (i < dcdata[r].length) data.push(dcdata[r][i])
      }
    }
    for (let i = 0; i < maxEcCount; i++) {
      for (let r = 0; r < rsBlocks.length; r++) {
        if (i < ecdata[r].length) data.push(ecdata[r][i])
      }
    }
    return data
  }
  static getErrorCorrectPolynomial(errorCorrectLength) {
    let a = new QRPolynomial([1], 0)
    for (let i = 0; i < errorCorrectLength; i++) {
      a = a.multiply(new QRPolynomial([1, QRMath.gexp(i)], 0))
    }
    return a
  }
}

/**
 * Generate SVG string for given text/URL
 */
export function generateQRCodeSVG(text, size = 180, margin = 2) {
  try {
    const qr = new QRCodeModel(0, QRErrorCorrectLevel.L)
    qr.addData(text)
    qr.make()
    const count = qr.getModuleCount()
    const totalCount = count + margin * 2
    let path = ''
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          path += `M${c + margin},${r + margin}h1v1h-1z `
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalCount} ${totalCount}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path d="${path.trim()}" fill="#003922"/></svg>`
  } catch (err) {
    console.error('[QRCode] Error:', err)
    return `<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;background:#f1f5f9;color:#64748b;font-size:0.75rem;">QR Code Indisponível</div>`
  }
}

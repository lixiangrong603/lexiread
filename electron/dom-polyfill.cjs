// Minimal DOMMatrix/DOMPoint/DOMRect polyfill for pdfjs-dist in Node.js main process.
// Vendored & simplified from @napi-rs/canvas/geometry.js

;(() => {

const M11 = 0, M12 = 1, M13 = 2, M14 = 3;
const M21 = 4, M22 = 5, M23 = 6, M24 = 7;
const M31 = 8, M32 = 9, M33 = 10, M34 = 11;
const M41 = 12, M42 = 13, M43 = 14, M44 = 15;
const A = M11, B = M12, C = M21, D = M22, E = M41, F = M42;

const DEGREE_PER_RAD = 180 / Math.PI;
const RAD_PER_DEGREE = Math.PI / 180;
const VALUES = Symbol('values');
const IS_2D = Symbol('is2D');

function multiply(first, second) {
  const dest = new Float64Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += first[i * 4 + k] * second[k * 4 + j];
      dest[i * 4 + j] = sum;
    }
  }
  return dest;
}

function newInstance(values) {
  const instance = Object.create(DOMMatrix.prototype);
  instance.constructor = DOMMatrix;
  instance[IS_2D] = true;
  instance[VALUES] = values;
  return instance;
}

class DOMMatrix {
  get m11() { return this[VALUES][M11]; } set m11(v) { this[VALUES][M11] = v; }
  get m12() { return this[VALUES][M12]; } set m12(v) { this[VALUES][M12] = v; }
  get m13() { return this[VALUES][M13]; } set m13(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M13] = v; }
  get m14() { return this[VALUES][M14]; } set m14(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M14] = v; }
  get m21() { return this[VALUES][M21]; } set m21(v) { this[VALUES][M21] = v; }
  get m22() { return this[VALUES][M22]; } set m22(v) { this[VALUES][M22] = v; }
  get m23() { return this[VALUES][M23]; } set m23(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M23] = v; }
  get m24() { return this[VALUES][M24]; } set m24(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M24] = v; }
  get m31() { return this[VALUES][M31]; } set m31(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M31] = v; }
  get m32() { return this[VALUES][M32]; } set m32(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M32] = v; }
  get m33() { return this[VALUES][M33]; } set m33(v) { if (v !== 1) this[IS_2D] = false; this[VALUES][M33] = v; }
  get m34() { return this[VALUES][M34]; } set m34(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M34] = v; }
  get m41() { return this[VALUES][M41]; } set m41(v) { this[VALUES][M41] = v; }
  get m42() { return this[VALUES][M42]; } set m42(v) { this[VALUES][M42] = v; }
  get m43() { return this[VALUES][M43]; } set m43(v) { if (v !== 0) this[IS_2D] = false; this[VALUES][M43] = v; }
  get m44() { return this[VALUES][M44]; } set m44(v) { if (v !== 1) this[IS_2D] = false; this[VALUES][M44] = v; }

  get a() { return this[VALUES][A]; } set a(v) { this[VALUES][A] = v; }
  get b() { return this[VALUES][B]; } set b(v) { this[VALUES][B] = v; }
  get c() { return this[VALUES][C]; } set c(v) { this[VALUES][C] = v; }
  get d() { return this[VALUES][D]; } set d(v) { this[VALUES][D] = v; }
  get e() { return this[VALUES][E]; } set e(v) { this[VALUES][E] = v; }
  get f() { return this[VALUES][F]; } set f(v) { this[VALUES][F] = v; }

  get is2D() { return this[IS_2D]; }
  get isIdentity() {
    const v = this[VALUES];
    return v[M11] === 1 && v[M12] === 0 && v[M13] === 0 && v[M14] === 0 &&
           v[M21] === 0 && v[M22] === 1 && v[M23] === 0 && v[M24] === 0 &&
           v[M31] === 0 && v[M32] === 0 && v[M33] === 1 && v[M34] === 0 &&
           v[M41] === 0 && v[M42] === 0 && v[M43] === 0 && v[M44] === 1;
  }

  static fromMatrix(init) {
    if (init instanceof DOMMatrix) return new DOMMatrix(init[VALUES]);
    throw new TypeError('Expected DOMMatrix');
  }
  static fromFloat32Array(init) {
    if (!(init instanceof Float32Array)) throw new TypeError('Expected Float32Array');
    return new DOMMatrix(init);
  }
  static fromFloat64Array(init) {
    if (!(init instanceof Float64Array)) throw new TypeError('Expected Float64Array');
    return new DOMMatrix(init);
  }

  constructor(init) {
    this[IS_2D] = true;
    this[VALUES] = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

    if (typeof init === 'string') {
      if (init === '') return;
      const tforms = init.split(/\)\s+/, 20).map(tform => {
        const type = tform.split(/\(/, 1)[0];
        const vals = tform.replace(type + '(', '').split(/,/).map(parseFloat);
        if (type === 'matrix' && vals.length === 6) return [vals[0], vals[1], 0, 0, vals[2], vals[3], 0, 0, 0, 0, 1, 0, vals[4], vals[5], 0, 1];
        if (type === 'matrix3d' && vals.length === 16) return vals;
        throw new Error(type + ' parsing not implemented');
      });
      if (tforms.length === 0) return;
      init = tforms[0];
      for (let i = 1; i < tforms.length; i++) init = multiply(tforms[i], init);
    }

    let i = 0;
    if (init && init.length === 6) {
      this.a = init[i++]; this.b = init[i++]; this.c = init[i++];
      this.d = init[i++]; this.e = init[i++]; this.f = init[i++];
    } else if (init && init.length === 16) {
      this.m11 = init[i++]; this.m12 = init[i++]; this.m13 = init[i++]; this.m14 = init[i++];
      this.m21 = init[i++]; this.m22 = init[i++]; this.m23 = init[i++]; this.m24 = init[i++];
      this.m31 = init[i++]; this.m32 = init[i++]; this.m33 = init[i++]; this.m34 = init[i++];
      this.m41 = init[i++]; this.m42 = init[i++]; this.m43 = init[i++]; this.m44 = init[i];
    } else if (init !== undefined) {
      throw new TypeError('Expected string or array.');
    }
  }

  multiply(other) { return newInstance(this[VALUES]).multiplySelf(other); }
  multiplySelf(other) {
    this[VALUES] = multiply(other[VALUES], this[VALUES]);
    if (!other.is2D) this[IS_2D] = false;
    return this;
  }
  preMultiplySelf(other) {
    this[VALUES] = multiply(this[VALUES], other[VALUES]);
    if (!other.is2D) this[IS_2D] = false;
    return this;
  }
  translate(tx, ty, tz) { return newInstance(this[VALUES]).translateSelf(tx, ty, tz); }
  translateSelf(tx = 0, ty = 0, tz = 0) {
    this[VALUES] = multiply([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1], this[VALUES]);
    if (tz !== 0) this[IS_2D] = false;
    return this;
  }
  scale(scaleX, scaleY, scaleZ, originX, originY, originZ) {
    return newInstance(this[VALUES]).scaleSelf(scaleX, scaleY, scaleZ, originX, originY, originZ);
  }
  scaleSelf(scaleX, scaleY, scaleZ, originX, originY, originZ) {
    if (typeof originX !== 'number') originX = 0;
    if (typeof originY !== 'number') originY = 0;
    if (typeof originZ !== 'number') originZ = 0;
    this.translateSelf(originX, originY, originZ);
    if (typeof scaleX !== 'number') scaleX = 1;
    if (typeof scaleY !== 'number') scaleY = scaleX;
    if (typeof scaleZ !== 'number') scaleZ = 1;
    this[VALUES] = multiply([scaleX, 0, 0, 0, 0, scaleY, 0, 0, 0, 0, scaleZ, 0, 0, 0, 0, 1], this[VALUES]);
    this.translateSelf(-originX, -originY, -originZ);
    if (scaleZ !== 1 || originZ !== 0) this[IS_2D] = false;
    return this;
  }
  rotate(rotX, rotY, rotZ) { return newInstance(this[VALUES]).rotateSelf(rotX, rotY, rotZ); }
  rotateSelf(rotX, rotY, rotZ) {
    if (rotY === undefined && rotZ === undefined) { rotZ = rotX; rotX = rotY = 0; }
    if (typeof rotY !== 'number') rotY = 0;
    if (typeof rotZ !== 'number') rotZ = 0;
    if (rotX !== 0 || rotY !== 0) this[IS_2D] = false;
    rotX *= RAD_PER_DEGREE; rotY *= RAD_PER_DEGREE; rotZ *= RAD_PER_DEGREE;
    let c = Math.cos(rotZ), s = Math.sin(rotZ);
    this[VALUES] = multiply([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], this[VALUES]);
    c = Math.cos(rotY); s = Math.sin(rotY);
    this[VALUES] = multiply([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1], this[VALUES]);
    c = Math.cos(rotX); s = Math.sin(rotX);
    this[VALUES] = multiply([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1], this[VALUES]);
    return this;
  }
  inverse() { return newInstance(this[VALUES].slice()).invertSelf(); }
  invertSelf() {
    if (this[IS_2D]) {
      const det = this.a * this.d - this.b * this.c;
      if (det !== 0) {
        const na = this.d / det, nb = -this.b / det, nc = -this.c / det, nd = this.a / det;
        const ne = (this.c * this.f - this.d * this.e) / det, nf = (this.b * this.e - this.a * this.f) / det;
        this.a = na; this.b = nb; this.c = nc; this.d = nd; this.e = ne; this.f = nf;
        return this;
      }
      this[IS_2D] = false;
      this[VALUES] = new Float64Array(16).fill(NaN);
      return this;
    }
    throw new Error('3D matrix inversion is not implemented.');
  }
  setMatrixValue(transformList) {
    const temp = new DOMMatrix(transformList);
    this[VALUES] = temp[VALUES]; this[IS_2D] = temp[IS_2D];
    return this;
  }
  toFloat32Array() { return Float32Array.from(this[VALUES]); }
  toFloat64Array() { return this[VALUES].slice(0); }
  toString() {
    if (this.is2D) return 'matrix(' + [this.a, this.b, this.c, this.d, this.e, this.f].join(', ') + ')';
    return 'matrix3d(' + Array.from(this[VALUES]).join(', ') + ')';
  }
}

class DOMPoint {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  static fromPoint(other) { return new DOMPoint(other.x, other.y, other.z ?? 0, other.w ?? 1); }
  matrixTransform(matrix) {
    const v = matrix[VALUES] || matrix;
    return new DOMPoint(
      this.x * v[M11] + this.y * v[M21] + this.z * v[M31] + this.w * v[M41],
      this.x * v[M12] + this.y * v[M22] + this.z * v[M32] + this.w * v[M42],
      this.x * v[M13] + this.y * v[M23] + this.z * v[M33] + this.w * v[M43],
      this.x * v[M14] + this.y * v[M24] + this.z * v[M34] + this.w * v[M44],
    );
  }
}

class DOMRect {
  constructor(x = 0, y = 0, width = 0, height = 0) { this.x = x; this.y = y; this.width = width; this.height = height; }
  static fromRect(other) { return new DOMRect(other.x, other.y, other.width, other.height); }
  get top() { return this.y; }
  get left() { return this.x; }
  get right() { return this.x + this.width; }
  get bottom() { return this.y + this.height; }
}

globalThis.DOMMatrix = DOMMatrix;
globalThis.DOMPoint = DOMPoint;
globalThis.DOMRect = DOMRect;

})();

/*
 * scene-gl.js —— WebGL2 渲染器
 * 极光 / 星野 / 6 万粒子圣诞树 / 雪 / Bloom / 色调映射 / 胶片颗粒
 * 礼物盒与拍立得卡片画在上层 2D 画布上（需要文字与图片）
 *
 * 对外接口与 scene.js（Canvas2D 兜底版）保持一致。
 */
export function createSceneGL(stage, options) {
  const { layout } = options;
  const opts = options;
  let theme = options.palette;

  const glCanvas = document.createElement('canvas');
  glCanvas.className = 'layer gl';
  const uiCanvas = document.createElement('canvas');
  uiCanvas.className = 'layer ui';
  stage.appendChild(glCanvas);
  stage.appendChild(uiCanvas);

  const gl = glCanvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 unavailable');

  const ctx = uiCanvas.getContext('2d');
  const TAU = Math.PI * 2;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let W = 1, H = 1, dpr = 1;
  let quality = 1;
  let statsCb = options.onStats || null;

  /* ---------------------------------------------------------------- 数学 */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => t * t * (3 - 2 * t);

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  /* ------------------------------------------------------------ 相机状态 */
  const cam = {
    yaw: 0.16, pitch: 0.06, targetYaw: 0.16, targetPitch: 0.06, baseYaw: 0.16, basePitch: 0.06,
    zoom: 1, targetZoom: 1, dist: 2.4, aspect: 1,
  };
  let camScale = 1; // px per world unit at z=0，用于 2D 覆盖层的命中测试

  /* -------------------------------------------------------------- 着色器 */
  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error('shader: ' + gl.getShaderInfoLog(s) + '\n' + src.slice(0, 400));
    }
    return s;
  }
  function program(vsSrc, fsSrc) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('link: ' + gl.getProgramInfoLog(p));
    }
    const uni = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      uni[info.name] = gl.getUniformLocation(p, info.name);
    }
    return { p, uni };
  }

  const QUAD_VS = `#version 300 es
  layout(location=0) in vec2 a;
  out vec2 vUv;
  void main(){ vUv = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }`;

  const NOISE = `
  float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vnoise(vec2 p){
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i), b = hash(i + vec2(1,0)), c = hash(i + vec2(0,1)), d = hash(i + vec2(1,1));
    return mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
  }
  float fbm(vec2 p){
    float v = 0.0, a = 0.5;
    for(int i=0;i<5;i++){ v += a * vnoise(p); p *= 2.03; a *= 0.5; }
    return v;
  }`;

  // —— 夜空：渐变 + 星 + 银河噪声
  const BG_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 outColor;
  uniform vec2 uRes;
  uniform float uTime;
  uniform vec3 uTop;
  uniform vec3 uBottom;
  uniform vec3 uHaze;
  ${NOISE}
  float starLayer(vec2 uv, float scale, float size, float seed){
    vec2 g = uv * scale;
    vec2 cell = floor(g);
    vec2 f = fract(g) - 0.5;
    float r = hash(cell + seed);
    if (r < 0.90) return 0.0;
    vec2 off = vec2(hash(cell + seed + 3.1), hash(cell + seed + 7.7)) - 0.5;
    float d = length(f - off * 0.7);
    float tw = 0.55 + 0.45 * sin(uTime * (0.6 + r) + r * 30.0);
    return smoothstep(size, 0.0, d) * tw * (r - 0.9) * 10.0;
  }
  void main(){
    vec2 uv = vUv;
    float horizon = smoothstep(1.05, 0.15, uv.y);
    vec3 col = mix(uBottom, uTop, pow(uv.y, 0.85));
    // 地平线附近的极光雾
    col += uHaze * pow(1.0 - abs(uv.y - 0.12), 6.0) * 0.35;
    // 银河带
    float band = exp(-pow((uv.y - 0.72 - 0.06 * sin(uv.x * 3.0)) * 6.5, 2.0));
    float neb = fbm(uv * vec2(3.0, 5.0) + vec2(uTime * 0.004, 0.0));
    col += uHaze * band * pow(neb, 2.2) * 0.55;
    // 星星
    float s = 0.0;
    s += starLayer(uv, 42.0, 0.11, 1.0) * 0.8;
    s += starLayer(uv, 26.0, 0.07, 5.0) * 1.4;
    s += starLayer(uv, 15.0, 0.05, 9.0) * 2.2;
    col += vec3(0.85, 0.9, 1.0) * s * (0.35 + 0.65 * horizon);
    // 轻微暗角，让中间更亮
    col *= 1.0 - 0.35 * pow(length((uv - 0.5) * vec2(1.1, 0.9)), 2.4);
    outColor = vec4(col, 1.0);
  }`;

  // —— 极光幕
  const AURORA_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 outColor;
  uniform float uTime;
  uniform vec3 uC1;
  uniform vec3 uC2;
  uniform vec3 uC3;
  uniform float uIntensity;
  uniform vec2 uRes;
  ${NOISE}
  void main(){
    vec2 uv = vUv;
    vec2 p = vec2(uv.x * 1.6, uv.y);
    float t = uTime * 0.1;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      // 幕帘基线：缓慢起伏
      float base = 0.34 + fi * 0.135
                 + 0.055 * sin(p.x * 2.7 + t * (1.1 + 0.35 * fi) + fi * 2.1)
                 + 0.03 * sin(p.x * 5.3 - t * 1.6 + fi);
      float d = p.y - base;
      // 只在基线以上发光，越往上越淡
      float body = smoothstep(-0.02, 0.06, d) * exp(-max(d, 0.0) * (4.2 - fi * 0.6));
      // 竖向丝缕：横向高频、纵向拉伸
      float s1 = fbm(vec2(p.x * 22.0 + fi * 17.0, p.y * 0.8 + t * 0.5));
      float s2 = fbm(vec2(p.x * 7.0 - fi * 9.0, p.y * 1.6 - t * 0.3));
      float streak = pow(s1, 1.5) * 0.75 + pow(s2, 2.0) * 0.85;
      // 横向明暗波
      float wave = 0.55 + 0.45 * sin(p.x * 6.0 - t * 1.8 + fi * 1.3);
      vec3 col = mix(uC1, uC2, clamp(0.35 + 0.5 * s2 + fi * 0.15, 0.0, 1.0));
      col = mix(col, uC3, clamp(d * 2.4, 0.0, 1.0) * 0.35);
      acc += col * body * (0.22 + 1.55 * streak) * wave;
    }
    // 底部薄雾
    acc += uC1 * pow(max(0.0, 0.22 - uv.y), 2.0) * 1.2;
    acc *= uIntensity;
    acc *= smoothstep(0.0, 0.12, uv.y);
    outColor = vec4(acc, 1.0);
  }`;
  // —— 地面光斑
  const GLOW_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 outColor;
  uniform vec3 uColor;
  uniform float uAlpha;
  void main(){
    vec2 uv = vUv - 0.5;
    uv.x *= 1.9;
    float d = length(uv);
    float g = exp(-d * 5.5) + 0.35 * exp(-d * 2.0);
    outColor = vec4(uColor * g * uAlpha, 1.0);
  }`;

  // —— 粒子（树、星、雪、浮尘共用一套 shader，靠 uMode 区分）
  const P_VS = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 aTarget;
  layout(location=1) in vec3 aStart;
  layout(location=2) in vec3 aColor;
  layout(location=3) in vec4 aMeta; // size, seed, delay, kind
  layout(location=4) in vec3 aS1;   // 星光云
  layout(location=5) in vec3 aS2;   // 花环
  layout(location=6) in vec3 aS3;   // 爱心
  uniform vec4 uShapeW;             // tree / cloud / ring / heart
  uniform mat4 uView;
  uniform mat4 uProj;
  uniform float uPxPerUnit;
  uniform float uProgress;
  uniform float uTime;
  uniform float uPointScale;
  uniform float uMirror;
  uniform float uScatter;   // 0 = 聚成树，1 = 散开成星尘
  uniform float uScatterSpread;
  out vec3 vColor;
  out float vAlpha;
  out float vKind;
  void main(){
    float size = aMeta.x, seed = aMeta.y, delay = aMeta.z, kind = aMeta.w;
    vec3 target = aTarget * uShapeW.x + aS1 * uShapeW.y + aS2 * uShapeW.z + aS3 * uShapeW.w;
    // 呼吸感：轻微上下浮动
    target.x += sin(uTime * 0.7 + seed * 6.28) * 0.0018;
    target.z += cos(uTime * 0.55 + seed * 5.11) * 0.0018;

    vec3 targetM = target;
    if (uMirror > 0.5) { targetM.y = -target.y * 0.92; targetM.x *= 0.96; targetM.z *= 0.96; }
    vec3 pos = aStart;
    float p = clamp((uProgress - delay * 0.55) / (1.0 - delay * 0.55), 0.0, 1.0);
    p = p * p * (3.0 - 2.0 * p);
    pos = mix(aStart, targetM, p);
    // 归位途中绕 Y 轴旋转，形成漩涡
    float ang = (1.0 - p) * (1.2 + seed * 2.0);
    float s = sin(ang), c = cos(ang);
    pos.xz = mat2(c, s, -s, c) * pos.xz;

    // 散开：按高度/角度散成一层缓慢旋转的星尘，每颗粒子有轻微延迟，形成波浪
    if (uScatter > 0.001) {
      float wave = clamp((uScatter - delay * 0.35) / (1.0 - delay * 0.35), 0.0, 1.0);
      wave = wave * wave * (3.0 - 2.0 * wave);
      vec3 dir = normalize(vec3(targetM.x, targetM.y * 0.45 + 0.10, targetM.z) + vec3(0.0001));
      float rad = uScatterSpread * (0.55 + seed * 0.62);
      vec3 scatterPos = dir * rad + vec3(0.0, seed * 0.22 - 0.05, 0.0);
      float spin = uTime * 0.16 + seed * 2.4;
      float ss = sin(spin), cc = cos(spin);
      scatterPos.xz = mat2(cc, ss, -ss, cc) * scatterPos.xz;
      pos = mix(pos, scatterPos, wave);
    }

    vec4 vp = uView * vec4(pos, 1.0);
    float z = max(0.0001, -vp.z);
    gl_Position = uProj * vp;

    float twinkle = 0.55 + 0.45 * sin(uTime * (1.1 + seed * 2.0) + seed * 40.0);
    if (kind > 0.5 && kind < 1.5) twinkle = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(uTime * (1.6 + seed * 3.0) + seed * 30.0), 2.0);
    float dist = length(size) ;
    gl_PointSize = clamp(size * uPxPerUnit / z * uPointScale * (0.75 + 0.5 * seed), 1.0, 64.0);
    vColor = aColor;
    vAlpha = twinkle * mix(0.25, 1.0, p);
    vKind = kind;
    // 远处的粒子淡一点，制造空气感
    vAlpha *= clamp(1.35 - z * 0.22, 0.25, 1.0);
  }`;

  const P_FS = `#version 300 es
  precision highp float;
  in vec3 vColor;
  in float vAlpha;
  in float vKind;
  out vec4 outColor;
  uniform float uAlpha;
  void main(){
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float d = dot(c, c);
    if (d > 1.0) discard;
    float core = exp(-d * 8.0);
    float halo = exp(-d * 3.2) * 0.16;
    float flare = 0.0;
    if (vKind > 0.5 && vKind < 1.5) {
      // 亮片：十字星芒
      flare += pow(max(0.0, 1.0 - abs(c.x) * 3.2), 5.0) * pow(max(0.0, 1.0 - abs(c.y) * 0.9), 1.0);
      flare += pow(max(0.0, 1.0 - abs(c.y) * 3.2), 5.0) * pow(max(0.0, 1.0 - abs(c.x) * 0.9), 1.0);
      flare *= 0.75;
    }
    float hot = exp(-d * 26.0) * 1.35;
    float a = (core * 0.8 + hot + halo + flare) * vAlpha * uAlpha;
    if (vKind > 0.5 && vKind < 1.5) a *= 1.25;
    outColor = vec4(vColor * a, 1.0);
  }`;

  // —— Bloom：亮度提取 + 高斯模糊
  const BRIGHT_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 outColor;
  uniform sampler2D uTex;
  uniform vec2 uTexel;
  uniform float uThreshold;
  void main(){
    vec3 c = vec3(0.0);
    c += texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
    c += texture(uTex, vUv + uTexel * vec2( 1.0, -1.0)).rgb;
    c += texture(uTex, vUv + uTexel * vec2(-1.0,  1.0)).rgb;
    c += texture(uTex, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
    c *= 0.25;
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float k = max(0.0, lum - uThreshold) / max(0.0001, lum);
    outColor = vec4(c * k, 1.0);
  }`;

  const BLUR_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 outColor;
  uniform sampler2D uTex;
  uniform vec2 uDir;
  void main(){
    vec3 sum = texture(uTex, vUv).rgb * 0.227027;
    sum += texture(uTex, vUv + uDir * 1.3846).rgb * 0.316216;
    sum += texture(uTex, vUv - uDir * 1.3846).rgb * 0.316216;
    sum += texture(uTex, vUv + uDir * 3.2308).rgb * 0.070270;
    sum += texture(uTex, vUv - uDir * 3.2308).rgb * 0.070270;
    outColor = vec4(sum, 1.0);
  }`;

  const COMP_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 outColor;
  uniform sampler2D uScene;
  uniform sampler2D uBloom1;
  uniform sampler2D uBloom2;
  uniform float uTime;
  uniform float uBloom;
  uniform float uExposure;
  uniform vec2 uRes;
  float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  void main(){
    vec3 c = texture(uScene, vUv).rgb;
    c += texture(uBloom1, vUv).rgb * uBloom;
    c += texture(uBloom2, vUv).rgb * uBloom * 0.75;
    c *= uExposure;
    // 柔和的高光压缩，避免糊成一团白
    c = c / (1.0 + c * 0.72);
    c = pow(c, vec3(1.06));
    // 暗角
    vec2 q = vUv - 0.5;
    float vig = 1.0 - 0.55 * pow(length(q * vec2(1.15, 1.0)) * 1.30, 2.1);
    c *= clamp(vig, 0.0, 1.0);
    // 胶片颗粒
    float g = hash(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5;
    c += g * 0.018;
    outColor = vec4(c, 1.0);
  }`;

  const bgProg = program(QUAD_VS, BG_FS);
  const auroraProg = program(QUAD_VS, AURORA_FS);
  const glowProg = program(QUAD_VS, GLOW_FS);
  const pProg = program(P_VS, P_FS);
  const brightProg = program(QUAD_VS, BRIGHT_FS);
  const blurProg = program(QUAD_VS, BLUR_FS);
  const compProg = program(QUAD_VS, COMP_FS);

  const quadVao = gl.createVertexArray();
  const quadBuf = gl.createBuffer();
  gl.bindVertexArray(quadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  /* ------------------------------------------------------------ 帧缓冲 */
  const hasFloat = !!gl.getExtension('EXT_color_buffer_float');
  const RT_FMT = hasFloat ? gl.RGBA16F : gl.RGBA8;
  const RT_TYPE = hasFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

  function makeTarget(w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, RT_FMT, w, h, 0, gl.RGBA, RT_TYPE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb, w, h };
  }
  function freeTarget(t) {
    if (!t) return;
    gl.deleteTexture(t.tex);
    gl.deleteFramebuffer(t.fb);
  }

  let rtScene = null, rtHalfA = null, rtHalfB = null, rtQuartA = null, rtQuartB = null;

  /* ------------------------------------------------------------ 粒子数据 */
  const P = {
    target: null, start: null, color: null, meta: null, count: 0,
    vao: null, bufs: [],
  };

  function buildParticles() {
    const branches = layout.branches;
    const needleA = hexToRgb(theme.needle || "#12331f");
    const needleB = hexToRgb(theme.needleLit || "#3d7d4c");
    // 颜色层次：白 / 主色 / 暖金 / 彩带金 / 红莓 / 冰蓝 / 玫瑰粉 / 薄荷绿 / 针叶亮绿
    const mixc2 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    const themeCols = [
      hexToRgb(theme.text),
      hexToRgb(theme.text),
      hexToRgb(theme.accent),
      hexToRgb(theme.warm),
      hexToRgb(theme.garland),
      hexToRgb(theme.main),
      hexToRgb("#a8dcff"),
      hexToRgb("#ffc2d8"),
      hexToRgb("#c8f6dc"),
      mixc2(needleB, hexToRgb(theme.main), 0.42),
    ];
    // kind: 0 细碎、1 亮片、2 体积尘、3 雪（单独画）
    const pos = [];
    const starts = [];
    const cols = [];
    const metas = [];

    const rnd = mulberry32(20261225);

    const cloudP = [];
    const ringP = [];
    const heartP = [];
    const push = (x, y, z, col, size, kind, delay) => {
      // 同一颗粒子的另外三种形态目标（云 / 环 / 心），用同一随机流保证可复现
      const q1 = rnd(), q2 = rnd(), q3 = rnd(), q4 = rnd(), q5 = rnd(), q6 = rnd();
      // 银河星云：四条旋臂 + 少量核心球核，扁平、铺开
      const bulge = q6 < 0.12;
      let gx, gy, gz;
      if (bulge) {
        const ba = q1 * TAU, bp = Math.acos(2 * q2 - 1), br = Math.pow(q3, 2.1) * 0.30;
        gx = Math.sin(bp) * Math.cos(ba) * br;
        gy = Math.cos(bp) * br * 0.62;
        gz = Math.sin(bp) * Math.sin(ba) * br;
      } else {
        const arm = Math.floor(q1 * 4) * (TAU / 4);
        const rr = 0.20 + 0.86 * Math.pow(q2, 0.62);          // 半径铺到 ~1.06
        const swirl = rr * 2.35;                               // 对数旋臂的弯度
        const jitter = (q3 - 0.5) * (0.26 + rr * 0.42);         // 旋臂的厚度
        const ang = arm + swirl + jitter;
        gx = Math.cos(ang) * rr * (1.0 + 0.10 * (q4 - 0.5));
        gz = Math.sin(ang) * rr;
        gy = (q5 - 0.5) * (0.075 + rr * 0.17);                 // 薄盘，越外越厚一点
      }
      const gTilt = 0.58;
      cloudP.push(
        gx,
        0.50 + gy * Math.cos(gTilt) - gz * Math.sin(gTilt) * 0.52,
        gz * Math.cos(gTilt) + gy * Math.sin(gTilt),
      );
      const ra = q4 * TAU, rt = q5 * TAU;
      const RR = 0.40 + 0.05 * q6, tube = 0.045 + 0.05 * q3;
      const rr2 = RR + tube * Math.cos(rt);
      // 立起来的花环：圆环在 XY 平面，稍微前倾
      const rx = Math.cos(ra) * rr2;
      const ry = Math.sin(ra) * rr2;
      ringP.push(rx, 0.52 + ry * 0.98, Math.sin(ra) * rr2 * 0.18 + tube * Math.sin(rt) * 0.9);
      const ht = q2 * TAU, hf = 0.24 + 0.76 * Math.pow(q1, 0.55);
      const hx = 16 * Math.pow(Math.sin(ht), 3);
      const hy = 13 * Math.cos(ht) - 5 * Math.cos(2 * ht) - 2 * Math.cos(3 * ht) - Math.cos(4 * ht);
      heartP.push(hx * 0.026 * hf, 0.52 + hy * 0.026 * hf, (q6 - 0.5) * 0.24);

      const r = Math.hypot(x, z);
      // 起点的球壳
      const th = rnd() * TAU;
      const ph = Math.acos(2 * rnd() - 1);
      const rad = 1.55 + rnd() * 1.1;
      starts.push(
        Math.sin(ph) * Math.cos(th) * rad,
        0.45 + Math.cos(ph) * rad * 0.72,
        Math.sin(ph) * Math.sin(th) * rad,
      );
      pos.push(x, y, z);
      const j = 0.86 + rnd() * 0.28;
      cols.push(clamp(col[0] * j, 0, 1), clamp(col[1] * j, 0, 1), clamp(col[2] * j, 0, 1));
      metas.push(size, rnd(), delay + rnd() * 0.12, kind);
    };

    const pick = () => {
      const r = rnd();
      if (r < 0.44) return themeCols[0];
      if (r < 0.60) return themeCols[5];
      if (r < 0.70) return themeCols[3];
      if (r < 0.78) return themeCols[4];
      if (r < 0.85) return themeCols[2];
      if (r < 0.90) return themeCols[6];
      if (r < 0.945) return themeCols[7];
      if (r < 0.98) return themeCols[8];
      return themeCols[9];
    };

    for (let bi = 0; bi < branches.length; bi++) {
      const br = branches[bi];
      const s = br.pts;
      const segs = 18;
      for (let si = 0; si <= segs; si++) {
        // 采样偏向外侧：枝条中后段更密，形成清晰的裙摆边缘
        const u = 0.28 + 0.72 * Math.pow(si / segs, 0.85);
        const [x, y, z] = samplePath(s, u);
        const rr = Math.min(1, Math.hypot(x, z) / 0.42);
        for (let k = 0; k < 3; k++) {
          const spread = 0.012 * (0.35 + u);
          const jx = x + (rnd() - 0.5) * spread;
          const jy = y + (rnd() - 0.5) * spread * 0.8;
          const jz = z + (rnd() - 0.5) * spread;
          const bright = rnd();
          const tipBoost = u > 0.72;
          const kind = bright > 0.88 || (tipBoost && bright > 0.55) ? 1 : 0;
          const size = kind === 1 ? 0.011 + rnd() * 0.010 : 0.0056 + rnd() * 0.0050;
          const delay = 0.05 + (1 - rr) * 0.55 + rnd() * 0.18;
          push(jx, jy, jz, pick(), size, kind, delay);
        }
      }
    }

    // 松针层：沿枝条铺一层深绿细点，树才有"绿"
    const mixc = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    for (let bi = 0; bi < branches.length; bi++) {
      const s = branches[bi].pts;
      for (let si = 0; si <= 11; si++) {
        const u = 0.22 + 0.78 * (si / 11);
        const [x, y, z] = samplePath(s, u);
        const rr = Math.min(1, Math.hypot(x, z) / 0.42);
        for (let k = 0; k < 2; k++) {
          const spread = 0.018 * (0.3 + u);
          const jx = x + (rnd() - 0.5) * spread;
          const jy = y + (rnd() - 0.5) * spread * 0.75;
          const jz = z + (rnd() - 0.5) * spread;
          const lit = clamp(u * 0.7 + rnd() * 0.3, 0, 1);
          push(jx, jy, jz, mixc(needleA, needleB, lit), 0.0036 + rnd() * 0.0034, 0,
               0.05 + (1 - rr) * 0.55 + rnd() * 0.2);
        }
      }
    }

    // 枝头水晶：枝条末梢的亮点
    for (let bi = 0; bi < branches.length; bi++) {
      const s = branches[bi].pts;
      const [tx, ty, tz] = samplePath(s, 1);
      for (let k = 0; k < 2; k++) {
        push(tx + (rnd() - 0.5) * 0.02, ty + (rnd() - 0.5) * 0.02, tz + (rnd() - 0.5) * 0.02,
             themeCols[k ? 3 : 0], 0.0075 + rnd() * 0.008, 1, 0.1 + rnd() * 0.5);
      }
    }

    // 外壳填充：贴着锥面撒一层细密的"星尘"
    const shell = 6200;
    for (let i = 0; i < shell; i++) {
      const y = 0.10 + Math.pow(rnd(), 0.92) * 0.94;
      const env = envelope(y);
      const a = rnd() * TAU;
      const rad = env * (0.78 + 0.22 * Math.pow(rnd(), 0.45));
      const col = rnd() < 0.7 ? themeCols[0] : pick();
      push(Math.cos(a) * rad, y + (rnd() - 0.5) * 0.012, Math.sin(a) * rad, col, 0.0044 + rnd() * 0.0044, 2, 0.18 + rnd() * 0.42);
    }
    // 内部少量体积尘，避免完全空心
    for (let i = 0; i < 1400; i++) {
      const y = 0.12 + Math.pow(rnd(), 0.9) * 0.9;
      const env = envelope(y);
      const rad = Math.pow(rnd(), 0.6) * env * 0.7;
      const a = rnd() * TAU;
      push(Math.cos(a) * rad, y, Math.sin(a) * rad, themeCols[0], 0.0022 + rnd() * 0.0022, 2, 0.2 + rnd() * 0.4);
    }

    // 树顶星周围的碎光
    for (let i = 0; i < 150; i++) {
      const a = rnd() * TAU;
      const r = Math.pow(rnd(), 0.6) * 0.12;
      push(
        Math.cos(a) * r,
        1.02 + (rnd() - 0.5) * 0.1,
        Math.sin(a) * r,
        themeCols[1],
        0.006 + rnd() * 0.01,
        rnd() > 0.6 ? 1 : 0,
        0.55 + rnd() * 0.3,
      );
    }

    P.count = pos.length / 3;
    P.target = new Float32Array(pos);
    P.start = new Float32Array(starts);
    P.color = new Float32Array(cols);
    P.meta = new Float32Array(metas);
    P.s1 = new Float32Array(cloudP);
    P.s2 = new Float32Array(ringP);
    P.s3 = new Float32Array(heartP);

    if (!P.vao) {
      P.vao = gl.createVertexArray();
      gl.bindVertexArray(P.vao);
      const specs = [
        [0, 3, P.target],
        [1, 3, P.start],
        [2, 3, P.color],
        [3, 4, P.meta],
        [4, 3, P.s1],
        [5, 3, P.s2],
        [6, 3, P.s3],
      ];
      specs.forEach(([loc, n, data]) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0);
        P.bufs[loc] = b;
      });
      gl.bindVertexArray(null);
    } else {
      gl.bindVertexArray(P.vao);
      const specs = [[0, 3, P.target], [1, 3, P.start], [2, 3, P.color], [3, 4, P.meta],
        [4, 3, P.s1], [5, 3, P.s2], [6, 3, P.s3]];
      specs.forEach(([loc, n, data]) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, P.bufs[loc]);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0);
      });
      gl.bindVertexArray(null);
    }
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function catmull(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }
  function samplePath(s, u) {
    const n = s.length;
    const x = u * (n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    const t = x - i;
    const p0 = s[Math.max(0, i - 1)], p1 = s[i], p2 = s[i + 1], p3 = s[Math.min(n - 1, i + 2)];
    return [
      catmull(p0[0], p1[0], p2[0], p3[0], t),
      catmull(p0[1], p1[1], p2[1], p3[1], t),
      catmull(p0[2], p1[2], p2[2], p3[2], t),
    ];
  }

  // 外形包络：直接用 Python 算好的分层半径插值，保证和枝条一致
  function envelope(y) {
    const tiers = layout.tiers;
    let lo = tiers[0], hi = tiers[tiers.length - 1];
    for (let i = 0; i < tiers.length; i++) {
      if (y >= tiers[i].y) { lo = tiers[i]; hi = tiers[Math.min(tiers.length - 1, i + 1)]; }
    }
    if (y <= tiers[0].y) return tiers[0].r;
    if (y >= hi.y) return hi.r * 0.6;
    const k = (y - lo.y) / Math.max(0.0001, hi.y - lo.y);
    return lerp(lo.r, hi.r, k);
  }

  /* ------------------------------------------------------------- 雪 / 尘 */
  const SNOW_N = 900;
  const snow = { pos: new Float32Array(SNOW_N * 3), vel: new Float32Array(SNOW_N * 3), color: new Float32Array(SNOW_N * 3), meta: new Float32Array(SNOW_N * 4), vao: null, bufs: [] };
  function buildSnow() {
    const rnd = mulberry32(77);
    const c = hexToRgb(theme.text);
    for (let i = 0; i < SNOW_N; i++) {
      snow.pos[i * 3] = (rnd() - 0.5) * 2.6;
      snow.pos[i * 3 + 1] = rnd() * 1.35;
      snow.pos[i * 3 + 2] = (rnd() - 0.5) * 2.2;
      snow.vel[i * 3] = (rnd() - 0.5) * 0.012;
      snow.vel[i * 3 + 1] = -(0.035 + rnd() * 0.075);
      snow.vel[i * 3 + 2] = (rnd() - 0.5) * 0.012;
      snow.color[i * 3] = c[0]; snow.color[i * 3 + 1] = c[1]; snow.color[i * 3 + 2] = c[2];
      snow.meta[i * 4] = 0.0016 + rnd() * 0.0030;
      snow.meta[i * 4 + 1] = rnd();
      snow.meta[i * 4 + 2] = 1;
      snow.meta[i * 4 + 3] = 3;
    }
    if (!snow.vao) {
      snow.vao = gl.createVertexArray();
      gl.bindVertexArray(snow.vao);
      [[0, 3, snow.pos], [1, 3, snow.pos], [2, 3, snow.color], [3, 4, snow.meta]].forEach(([loc, n, data], idx) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0);
        snow.bufs[idx] = b;
      });
      gl.bindVertexArray(null);
    }
  }

  /* ----------------------------------------------------------- 主题变量 */
  const uniforms = {
    top: hexToRgb(theme.bgTop || theme.bg),
    bottom: hexToRgb(theme.bgBottom || theme.bg),
    haze: hexToRgb(theme.aurora[0]),
    c1: hexToRgb(theme.aurora[0]),
    c2: hexToRgb(theme.aurora[2] || theme.aurora[1]),
    c3: hexToRgb(theme.aurora[3] || theme.accent),
    warm: hexToRgb(theme.warm),
    accent: hexToRgb(theme.accent),
  };

  function applyTheme(next) {
    theme = next;
    uniforms.top = hexToRgb(theme.bgTop || theme.bg);
    uniforms.bottom = hexToRgb(theme.bgBottom || theme.bg);
    uniforms.haze = hexToRgb(theme.aurora[0]);
    uniforms.c1 = hexToRgb(theme.aurora[0]);
    uniforms.c2 = hexToRgb(theme.aurora[2] || theme.aurora[1]);
    uniforms.c3 = hexToRgb(theme.aurora[3] || theme.accent);
    uniforms.warm = hexToRgb(theme.warm);
    uniforms.accent = hexToRgb(theme.accent);
    buildParticles();
    buildSnow();
  }

  /* ------------------------------------------------------------- 尺寸 */
  function resize() {
    const rect = stage.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(1, Math.round(rect.width));
    H = Math.max(1, Math.round(rect.height));
    const rw = Math.round(W * dpr * Math.min(1, 1.0));
    const rh = Math.round(H * dpr * Math.min(1, 1.0));

    glCanvas.width = rw; glCanvas.height = rh;
    uiCanvas.width = rw; uiCanvas.height = rh;
    glCanvas.style.width = W + 'px'; glCanvas.style.height = H + 'px';
    uiCanvas.style.width = W + 'px'; uiCanvas.style.height = H + 'px';

    freeTarget(rtScene); freeTarget(rtHalfA); freeTarget(rtHalfB);
    freeTarget(rtQuartA); freeTarget(rtQuartB);
    rtScene = makeTarget(rw, rh);
    rtHalfA = makeTarget(Math.max(1, rw >> 1), Math.max(1, rh >> 1));
    rtHalfB = makeTarget(Math.max(1, rw >> 1), Math.max(1, rh >> 1));
    rtQuartA = makeTarget(Math.max(1, rw >> 2), Math.max(1, rh >> 2));
    rtQuartB = makeTarget(Math.max(1, rw >> 2), Math.max(1, rh >> 2));

    const fov = (40 * Math.PI) / 180;
    const tan = Math.tan(fov / 2);
    const portrait = H > W * 1.1;
    cam.aspect = W / H;
    const fill = portrait ? 0.90 : 0.74;
    const dH = 1.12 / (fill * 2 * tan);
    const dW = 0.92 / (fill * 2 * tan * cam.aspect);
    cam.dist = Math.max(dH, dW);
    camScale = H / (2 * cam.dist * tan);
    ctx.setTransform(rw / W, 0, 0, rh / H, 0, 0);
  }

  /* ------------------------------------------------------------- 矩阵 */
  function mat4Perspective(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
    out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
    out[8] = 0; out[9] = 0; out[10] = (far + near) / (near - far); out[11] = -1;
    out[12] = 0; out[13] = 0; out[14] = (2 * far * near) / (near - far); out[15] = 0;
    return out;
  }
  function mat4LookAt(out, eye, center, up) {
    let z0 = eye[0] - center[0], z1 = eye[1] - center[1], z2 = eye[2] - center[2];
    let len = Math.hypot(z0, z1, z2) || 1;
    z0 /= len; z1 /= len; z2 /= len;
    let x0 = up[1] * z2 - up[2] * z1, x1 = up[2] * z0 - up[0] * z2, x2 = up[0] * z1 - up[1] * z0;
    len = Math.hypot(x0, x1, x2);
    if (!len) { x0 = 1; x1 = 0; x2 = 0; } else { x0 /= len; x1 /= len; x2 /= len; }
    const y0 = z1 * x2 - z2 * x1, y1 = z2 * x0 - z0 * x2, y2 = z0 * x1 - z1 * x0;
    out[0] = x0; out[1] = y0; out[2] = z0; out[3] = 0;
    out[4] = x1; out[5] = y1; out[6] = z1; out[7] = 0;
    out[8] = x2; out[9] = y2; out[10] = z2; out[11] = 0;
    out[12] = -(x0 * eye[0] + x1 * eye[1] + x2 * eye[2]);
    out[13] = -(y0 * eye[0] + y1 * eye[1] + y2 * eye[2]);
    out[14] = -(z0 * eye[0] + z1 * eye[1] + z2 * eye[2]);
    out[15] = 1;
    return out;
  }

  const viewMat = new Float32Array(16);
  const projMat = new Float32Array(16);
  const eye = [0, 0.5, 0];
  const center = [0, 0.5, 0];

  function updateCamera() {
    // 电影感：极慢的呼吸式漂移 + 散开/收拢时的推拉与轻微震动
    const driftYaw = Math.sin(t * 0.055) * 0.10;
    const driftPitch = Math.sin(t * 0.041 + 1.2) * 0.016;
    const bobY = Math.sin(t * 0.33) * 0.008;
    cam.yaw = lerp(cam.yaw, cam.targetYaw + driftYaw, 0.06);
    cam.pitch = lerp(cam.pitch, cam.targetPitch + driftPitch, 0.06);
    cam.zoom = lerp(cam.zoom, cam.targetZoom, 0.09);
    const d = (cam.dist / cam.zoom) * (1 + push * 0.22 + scatter * 0.10);
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const shx = Math.sin(t * 61.7) * shake * 0.020;
    const shy = Math.sin(t * 47.3 + 1.7) * shake * 0.016;
    eye[0] = center[0] + d * cp * sy + shx;
    eye[1] = center[1] + d * sp + bobY + shy;
    eye[2] = center[2] + d * cp * cy;
    mat4Perspective(projMat, (40 * Math.PI) / 180, cam.aspect, 0.05, 40);
    mat4LookAt(viewMat, eye, center, [0, 1, 0]);
  }

  function projectPoint(x, y, z) {
    // 与 GL 一致的手工投影，用于 2D 覆盖层与命中测试
    const vx = viewMat[0] * x + viewMat[4] * y + viewMat[8] * z + viewMat[12];
    const vy = viewMat[1] * x + viewMat[5] * y + viewMat[9] * z + viewMat[13];
    const vz = viewMat[2] * x + viewMat[6] * y + viewMat[10] * z + viewMat[14];
    const f = 1 / Math.tan((40 * Math.PI) / 360);
    const px = (vx * f) / cam.aspect / Math.max(0.0001, -vz);
    const py = (vy * f) / Math.max(0.0001, -vz);
    return [W * 0.5 + px * W * 0.5, H * 0.5 - py * H * 0.5, 1 / Math.max(0.2, -vz)];
  }

  /* ------------------------------------------------------------- 礼物层 */
  const gifts = [];
  let expanded = -1;   // 当前放大查看的照片
  let photoCount = 0;
  let allOpenFired = false;
  const imageCache = new Map();
  const bursts = [];

  function loadImage(src) {
    if (!src) return null;
    if (imageCache.has(src)) return imageCache.get(src);
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
    imageCache.set(src, img);
    return img;
  }

  // 树上的照片球：挂在枝条末梢，点一下飞出来变成卡片
  function buildOrbs(count) {
    orbs = [];
    const br = layout.branches;
    if (!br || !br.length || count <= 0) return;
    // 按高度分层挑枝条，让照片球均匀分布
    const picked = [];
    for (let k = 0; k < count; k++) {
      const want = 0.22 + (k + 0.5) / count * 0.62;
      let best = -1, bestD = 9;
      for (let i = 0; i < br.length; i += 3) {
        const tip = br[i].pts[br[i].pts.length - 1];
        const d = Math.abs(tip[1] - want) + (picked.includes(i) ? 1 : 0);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best < 0) continue;
      picked.push(best);
      const tip = br[best].pts[br[best].pts.length - 1];
      const r = Math.hypot(tip[0], tip[2]) || 1;
      const pull = 0.88;
      orbs.push({ p: [tip[0] * pull, tip[1] - 0.012, tip[2] * pull], i: k, spin: rnd2(k) * TAU });
    }
  }
  const rnd2 = (k) => {
    const x = Math.sin(k * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };

  function setPhotos(list) {
    photoCount = Math.min(list.length, layout.gifts.length);
    buildOrbs(Math.min(photoCount, 5));
    for (let i = 0; i < layout.gifts.length; i++) {
      const old = gifts[i] || { phase: 0, target: 0, opened: false };
      const p = list[i] || null;
      gifts[i] = {
        phase: old.phase, target: 0, opened: old.opened && old.phase > 0.9,
        photo: p, img: p ? loadImage(p.src) : null, hit: null,
        tilt: (i % 2 === 0 ? -1 : 1) * 0.6,
      };
    }
    allOpenFired = false;
  }

  function openGift(i) {
    const g = gifts[i];
    if (!g || !g.photo) return false;
    if (g.target === 1) return false;
    g.target = 1;
    g.opened = true;
    g.flyAt = performance.now();
    spawnBurst(layout.gifts[i].p, 26);
    opts.onGiftOpen && opts.onGiftOpen(i, gifts[i].photo);
    return true;
  }
  function closeGift(i) {
    const g = gifts[i];
    if (!g || g.target === 0) return false;
    g.flyAt = 0;
    if (expanded === i) expanded = -1;
    g.target = 0;
    return true;
  }
  function toggleGift(i) {
    const g = gifts[i];
    if (!g || !g.photo) return false;
    if (g.target === 1) return closeGift(i);
    return openGift(i);
  }
  function openNext() {
    for (let i = 0; i < gifts.length; i++) if (gifts[i] && gifts[i].photo && gifts[i].target === 0) return openGift(i);
    return false;
  }
  function openAll() { for (let i = 0; i < gifts.length; i++) openGift(i); }
  function closeAll() { for (let i = 0; i < gifts.length; i++) closeGift(i); }
  function isOpened(i) { return !!(gifts[i] && gifts[i].target === 1); }
  function openedCount() { return gifts.filter((g) => g && g.target === 1).length; }

  function spawnBurst(p, n) {
    for (let k = 0; k < n; k++) {
      bursts.push({
        x: p[0] + (Math.random() - 0.5) * 0.05,
        y: p[1] + 0.02,
        z: p[2] + (Math.random() - 0.5) * 0.05,
        vx: (Math.random() - 0.5) * 0.22,
        vy: 0.16 + Math.random() * 0.3,
        vz: (Math.random() - 0.5) * 0.22,
        life: 1.1 + Math.random() * 0.7,
        age: 0,
        size: 0.004 + Math.random() * 0.004,
      });
    }
  }

  function roundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }
  function rgba(hex, a) {
    const c = hexToRgb(hex);
    return `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
  }
  function mixHex(a, b, t) {
    const A = hexToRgb(a), B = hexToRgb(b);
    const c = [lerp(A[0], B[0], t), lerp(A[1], B[1], t), lerp(A[2], B[2], t)];
    return `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
  }
  function wrapText(c, text, maxW) {
    const out = [];
    let line = '';
    for (const ch of text) {
      if (c.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; }
      else line += ch;
    }
    if (line) out.push(line);
    return out;
  }

  /* ------------------------------------------------- 2D 装饰层：彩带/挂饰/星 */
  let glowSprite = null;
  let glowSpriteColor = '';
  function getGlowSprite() {
    if (glowSprite && glowSpriteColor === theme.garland) return glowSprite;
    glowSpriteColor = theme.garland;
    glowSprite = document.createElement('canvas');
    glowSprite.width = glowSprite.height = 64;
    const g = glowSprite.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.3, rgba(theme.garland, 0.75));
    grad.addColorStop(0.65, rgba(theme.warm, 0.25));
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return glowSprite;
  }

  function drawGarland(fade) {
    if (fade <= 0.01) return;
    const sprite = getGlowSprite();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    layout.garland.forEach((strand, si) => {
      for (let i = 0; i < strand.length - 1; i++) {
        const a = projectPoint(strand[i][0], strand[i][1], strand[i][2]);
        const b = projectPoint(strand[i + 1][0], strand[i + 1][1], strand[i + 1][2]);
        const u = i / strand.length;
        const grow = clamp(fade * 1.7 - u * 0.6, 0, 1);
        if (grow <= 0) continue;
        const pulse = Math.pow(Math.max(0, Math.sin((t * 0.5 - u * 2.0 + si) * Math.PI)), 10);
        // 拐杖糖条纹：红/米白交替，条带沿彩带螺旋推进
        const stripe = Math.floor(i / 4 + si * 3) % 2 === 0;
        const stripeCol = stripe ? theme.accent : theme.main;
        ctx.globalAlpha = (0.30 + pulse * 0.6) * grow;
        ctx.strokeStyle = rgba(stripeCol, 1);
        ctx.lineWidth = Math.max(0.7, (1.35 + pulse * 2.0) * dpr * a[2]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
        // 糖果表面的高光丝
        ctx.globalAlpha = (0.10 + pulse * 0.30) * grow;
        ctx.strokeStyle = rgba(theme.text, 0.9);
        ctx.lineWidth = Math.max(0.4, 0.5 * dpr * a[2]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1] - 0.8 * dpr);
        ctx.lineTo(b[0], b[1] - 0.8 * dpr);
        ctx.stroke();
        if (i % 3 === 0) {
          const sz = Math.max(2, (1.6 + pulse * 4.8) * dpr * a[2] * 2.4);
          ctx.globalAlpha = (0.20 + pulse * 0.7) * grow;
          ctx.drawImage(sprite, a[0] - sz, a[1] - sz, sz * 2, sz * 2);
        }
      }
    });
    ctx.restore();
  }

  function drawBaubles(fade) {
    if (fade <= 0.35) return;
    const a0 = clamp((fade - 0.35) / 0.65, 0, 1);
    ctx.save();
    for (const b of layout.baubles) {
      const [px, py, persp] = projectPoint(b.p[0], b.p[1], b.p[2]);
      const r = Math.max(2.6, b.s * camScale * persp * 2.7);
      const col = [theme.accent, theme.warm, theme.main, theme.garland][b.c % 4];
      const g = ctx.createRadialGradient(px - r * 0.36, py - r * 0.42, r * 0.04, px, py, r);
      g.addColorStop(0, 'rgba(255,255,255,0.95)');
      g.addColorStop(0.32, rgba(col, 0.92));
      g.addColorStop(0.78, rgba(col, 0.42));
      g.addColorStop(1, rgba(col, 0.04));
      ctx.globalAlpha = 0.92 * persp * a0;
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(px, py, r, 0, TAU); ctx.fill();
      // 高光点 + 一圈细边，让球看起来是实心金属
      ctx.globalAlpha = 0.9 * persp * a0;
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.arc(px - r * 0.34, py - r * 0.40, Math.max(0.6, r * 0.20), 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 0.28 * persp * a0;
      ctx.strokeStyle = rgba(theme.garland, 0.85);
      ctx.lineWidth = Math.max(0.5, r * 0.10);
      ctx.beginPath(); ctx.arc(px, py, r * 0.98, 0, TAU); ctx.stroke();
      ctx.globalAlpha = 0.30 * persp * a0;
      ctx.strokeStyle = rgba(theme.garland, 0.55);
      ctx.lineWidth = Math.max(0.5, 1 * dpr);
      ctx.beginPath(); ctx.moveTo(px, py - r); ctx.lineTo(px, py - r * 3.4); ctx.stroke();
    }
    ctx.restore();
  }

  // 从树顶星洒下来的柔光
  function drawShaft(fade) {
    if (fade <= 0.4) return;
    const grow = clamp((fade - 0.4) / 0.6, 0, 1);
    const [sx, sy] = projectPoint(0, layout.star.p[1], 0);
    const [bx, by] = projectPoint(0, 0.02, 0);
    const topW = Math.max(8, 0.03 * camScale);
    const botW = Math.max(40, 0.42 * camScale);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createLinearGradient(0, sy, 0, by);
    g.addColorStop(0, rgba(theme.warm, 0.085 * grow));
    g.addColorStop(0.4, rgba(theme.warm, 0.03 * grow));
    g.addColorStop(1, rgba(theme.garland, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(sx - topW, sy);
    ctx.lineTo(sx + topW, sy);
    ctx.lineTo(bx + botW, by);
    ctx.lineTo(bx - botW, by);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawStar(fade) {
    if (fade <= 0.45) return;
    const grow = clamp((fade - 0.45) / 0.55, 0, 1);
    const s = layout.star;
    const [px, py, persp] = projectPoint(s.p[0], s.p[1] + 0.01, s.p[2]);
    const R = Math.max(6, s.size * camScale * persp);
    const pulse = 0.9 + 0.1 * Math.sin(t * 1.5);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const halo = ctx.createRadialGradient(px, py, 0, px, py, R * 6.5 * pulse);
    halo.addColorStop(0, rgba(theme.garland, 0.85 * grow));
    halo.addColorStop(0.18, rgba(theme.warm, 0.45 * grow));
    halo.addColorStop(0.45, rgba(theme.warm, 0.12 * grow));
    halo.addColorStop(1, rgba(theme.warm, 0));
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(px, py, R * 6.5 * pulse, 0, TAU); ctx.fill();

    // 光芒
    ctx.globalAlpha = 0.35 * grow;
    ctx.strokeStyle = rgba(theme.text, 1);
    ctx.lineWidth = Math.max(0.6, 1.1 * dpr);
    for (let i = 0; i < s.rays; i++) {
      const a = (i / s.rays) * TAU + t * 0.1;
      const len = R * (2.2 + 1.5 * (0.5 + 0.5 * Math.sin(t * 1.2 + i)));
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(a) * R * 0.7, py + Math.sin(a) * R * 0.7);
      ctx.lineTo(px + Math.cos(a) * len, py + Math.sin(a) * len);
      ctx.stroke();
    }

    // 五角星本体
    const spikes = 5;
    const outer = R * 1.28;
    const inner = R * 0.62;
    ctx.globalAlpha = grow;
    const body = ctx.createRadialGradient(px, py, 0, px, py, outer);
    body.addColorStop(0, 'rgba(255,252,238,1)');
    body.addColorStop(0.55, rgba(theme.garland, 0.95));
    body.addColorStop(1, rgba(theme.warm, 0.2));
    ctx.fillStyle = body;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const rad = i % 2 === 0 ? outer : inner;
      const a = (i / (spikes * 2)) * TAU - Math.PI / 2 + Math.sin(t * 0.4) * 0.02;
      const x = px + Math.cos(a) * rad;
      const y = py + Math.sin(a) * rad;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  function drawCardAt(c, state, cx, cy, cw, ch, rot, alpha) {
    c.save();
    c.translate(cx, cy + cw * 0.34);
    c.rotate(rot);
    drawCard(c, state, Math.min(1, alpha * 1.15), cw, ch, 0, dpr);
    c.restore();
  }

  function drawCard(c, state, phase, cw, ch, rise, scale) {
    const tilt = (state.tilt || 0) * 0.05 + Math.sin(t * 0.9 + cw) * 0.01 * phase;
    c.save();
    c.translate(0, -cw * 0.34 - rise);
    c.rotate(tilt);
    c.globalAlpha = Math.min(1, phase * 1.7) * 0.99;

    c.save();
    c.shadowColor = 'rgba(0,0,0,0.6)';
    c.shadowBlur = 30 * scale;
    c.shadowOffsetY = 12 * scale;
    c.fillStyle = '#f7f3ea';
    roundRect(c, -cw / 2, -ch / 2, cw, ch, cw * 0.02);
    c.fill();
    c.restore();

    const pad = cw * 0.062;
    const pw = cw - pad * 2;
    const ph = ch - pad * 2 - cw * 0.17;
    const img = state.img;
    const ready = img && img.complete && img.naturalWidth;
    c.save();
    c.beginPath();
    c.rect(-cw / 2 + pad, -ch / 2 + pad, pw, ph);
    c.clip();
    if (ready) {
      const ir = img.naturalWidth / img.naturalHeight;
      const br = pw / ph;
      let dw = pw, dh = ph, dx = 0, dy = 0;
      if (ir > br) { dw = ph * ir; dx = (pw - dw) / 2; } else { dh = pw / ir; dy = (ph - dh) / 2; }
      const x0 = -cw / 2 + pad, y0 = -ch / 2 + pad;
      c.drawImage(img, x0 + dx, y0 + dy, dw, dh);
    } else {
      const g2 = c.createLinearGradient(0, -ch / 2, 0, ch / 2);
      g2.addColorStop(0, rgba(theme.aurora[0], 0.5));
      g2.addColorStop(1, rgba(theme.bg, 0.9));
      c.fillStyle = g2;
      c.fillRect(-cw / 2 + pad, -ch / 2 + pad, pw, ph);
    }
    c.restore();

    c.strokeStyle = 'rgba(255,255,255,0.30)';
    c.lineWidth = 1 * scale;
    c.strokeRect(-cw / 2 + pad, -ch / 2 + pad, pw, ph);

    const caption = (state.photo.caption || '').trim();
    if (caption) {
      c.fillStyle = '#2b303b';
      const size2 = Math.round(cw * 0.075);
      c.font = `${size2}px "Segoe Script","Bradley Hand","Kaiti SC","STKaiti","KaiTi",cursive`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const lines = wrapText(c, caption, cw * 0.84).slice(0, 2);
      const baseY = ch / 2 - pad - cw * 0.07 * lines.length;
      lines.forEach((line, k) => c.fillText(line, 0, baseY + k * size2 * 1.3));
    }
    c.restore();
  }

  function drawOrbs(treeW) {
    if (!orbs.length) return;
    const scale = dpr;
    for (const orb of orbs) {
      const g = gifts[orb.i];
      if (!g || !g.img || !g.img.complete || !g.img.naturalWidth) continue;
      // 已经展开成卡片的，就不再画球
      if (g.phase > 0.08) continue;
      const [px, py, persp] = projectPoint(orb.p[0], orb.p[1], orb.p[2]);
      const r = Math.max(11, 0.064 * camScale * persp);
      const a = (0.35 + 0.65 * treeW) * (0.55 + 0.45 * Math.sin(t * 1.4 + orb.spin));
      ctx.save();
      ctx.globalAlpha = clamp(a, 0, 1);
      // 外圈柔光
      ctx.globalCompositeOperation = 'lighter';
      const gd = ctx.createRadialGradient(px, py, r * 0.6, px, py, r * 2.1);
      gd.addColorStop(0, rgba(theme.garland, 0.5));
      gd.addColorStop(1, rgba(theme.garland, 0));
      ctx.fillStyle = gd;
      ctx.beginPath(); ctx.arc(px, py, r * 2.1, 0, TAU); ctx.fill();
      // 照片
      ctx.globalCompositeOperation = 'source-over';
      ctx.beginPath(); ctx.arc(px, py, r * 0.92, 0, TAU); ctx.clip();
      const img = g.img;
      const s0 = Math.max((r * 1.84) / img.naturalWidth, (r * 1.84) / img.naturalHeight);
      const dw = img.naturalWidth * s0, dh = img.naturalHeight * s0;
      ctx.drawImage(img, px - dw / 2, py - dh / 2, dw, dh);
      ctx.restore();
      // 金圈
      ctx.save();
      ctx.globalAlpha = clamp(a * 1.3, 0, 1);
      ctx.strokeStyle = rgba(theme.garland, 0.85);
      ctx.lineWidth = Math.max(1, r * 0.075);
      ctx.beginPath(); ctx.arc(px, py, r * 0.92, 0, TAU); ctx.stroke();
      // 高光 + 内阴影，让它看起来像一颗球，而不是一张圆形贴纸
      const hx = px - r * 0.34, hy = py - r * 0.40;
      const hg = ctx.createRadialGradient(hx, hy, 0, hx, hy, r * 0.95);
      hg.addColorStop(0, 'rgba(255,255,255,0.50)');
      hg.addColorStop(0.35, 'rgba(255,255,255,0.12)');
      hg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = hg;
      ctx.beginPath(); ctx.arc(px, py, r * 0.92, 0, TAU); ctx.fill();
      const sg = ctx.createRadialGradient(px + r * 0.32, py + r * 0.36, r * 0.25, px + r * 0.32, py + r * 0.36, r * 1.15);
      sg.addColorStop(0, 'rgba(0,0,0,0)');
      sg.addColorStop(1, 'rgba(0,0,0,0.42)');
      ctx.fillStyle = sg;
      ctx.beginPath(); ctx.arc(px, py, r * 0.92, 0, TAU); ctx.fill();
      ctx.restore();
      orb.hit = [px, py, r * 1.15];
    }
  }

  function drawGiftLayer(dt) {
    const scale = dpr;
    ctx.clearRect(0, 0, uiCanvas.width / scale, uiCanvas.height / scale);
    const treeW = shapeW[0];
    drawOrbs(treeW);
    drawShaft(intro * treeW);
    drawGarland(intro * treeW);
    drawBaubles(intro * treeW);
    drawStar(intro * treeW);
    ctx.save();

    // 礼物盒：从远到近排序，保证遮挡关系
    const items = layout.gifts.map((g, i) => ({ g, i, z: projectPoint(g.p[0], g.p[1], g.p[2])[2] }))
      .sort((a, b) => a.z - b.z);

    for (const { g, i } of items) {
      const state = gifts[i] || { phase: 0, target: 0, photo: null };
      const k = Math.min(1, dt * 8);
      state.phase += (state.target - state.phase) * k;
      const phase = state.phase || 0;
      const [px, py, persp] = projectPoint(g.p[0], g.p[1], g.p[2]);
      const w = g.s * camScale * persp * 1.55;
      const h = w * 0.94;
      const col = [theme.accent, theme.warm, theme.garland, theme.main][g.c % 4];
      const alpha = (0.5 + 0.5 * persp) * (state.photo ? 1 : 0.85) * Math.max(0, Math.min(1, (treeW - 0.15) / 0.5));

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(g.rot * 0.22);
      ctx.globalAlpha = alpha;

      const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.8);
      sh.addColorStop(0, 'rgba(0,0,0,0.55)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.beginPath(); ctx.ellipse(0, 0, w * 0.72, h * 0.2, 0, 0, TAU); ctx.fill();

      // 盒底暖光
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 1.15);
      pool.addColorStop(0, rgba(theme.warm, 0.22));
      pool.addColorStop(0.5, rgba(theme.warm, 0.07));
      pool.addColorStop(1, rgba(theme.warm, 0));
      ctx.fillStyle = pool;
      ctx.beginPath(); ctx.ellipse(0, 0, w * 1.15, h * 0.34, 0, 0, TAU); ctx.fill();
      ctx.restore();

      // 缎面：竖向褶皱明暗 + 顶部柔光 + 一道高光，看起来是布不是纸
      const body = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
      for (let f = 0; f <= 5; f++) {
        const k = f / 5;
        const band = Math.abs(Math.sin(k * Math.PI));
        body.addColorStop(k, mixHex(col, f % 2 === 0 ? '#ffffff' : '#000000', 0.10 + band * 0.26));
      }
      ctx.fillStyle = body;
      roundRect(ctx, -w / 2, -h, w, h, w * 0.08);
      ctx.fill();
      const topSheen = ctx.createLinearGradient(0, -h, 0, -h * 0.2);
      topSheen.addColorStop(0, 'rgba(255,255,255,0.30)');
      topSheen.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = topSheen;
      roundRect(ctx, -w / 2, -h, w, h * 0.8, w * 0.08);
      ctx.fill();
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const spec = ctx.createLinearGradient(-w * 0.40, 0, -w * 0.02, 0);
      spec.addColorStop(0, 'rgba(255,255,255,0)');
      spec.addColorStop(0.5, 'rgba(255,255,255,0.34)');
      spec.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = spec;
      ctx.fillRect(-w * 0.42, -h * 0.97, w * 0.36, h * 0.94);
      ctx.restore();

      // 顶面：让盒子看起来是立体方块
      ctx.fillStyle = mixHex(col, '#ffffff', 0.28);
      ctx.beginPath();
      ctx.moveTo(-w * 0.42, -h);
      ctx.lineTo(-w * 0.30, -h * 1.14);
      ctx.lineTo(w * 0.52, -h * 1.14);
      ctx.lineTo(w * 0.42, -h);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = mixHex(col, '#ffffff', 0.12);
      ctx.beginPath();
      ctx.moveTo(w * 0.42, -h);
      ctx.lineTo(w * 0.52, -h * 1.14);
      ctx.lineTo(w * 0.52, -h * 0.16);
      ctx.lineTo(w * 0.42, 0);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = rgba(theme.garland, 0.92);
      ctx.fillRect(-w * 0.045, -h, w * 0.09, h);
      ctx.fillRect(-w / 2, -h * 0.52, w, h * 0.1);
      // 缎带高光
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(-w * 0.045, -h, w * 0.022, h);

      ctx.save();
      ctx.translate(0, -h * 0.98 - phase * h * 0.6);
      ctx.rotate(-phase * 0.6);
      const lid = ctx.createLinearGradient(-w * 0.55, -h * 0.2, w * 0.55, h * 0.2);
      lid.addColorStop(0, mixHex(col, '#ffffff', 0.62));
      lid.addColorStop(0.45, mixHex(col, '#ffffff', 0.20));
      lid.addColorStop(1, mixHex(col, '#000000', 0.26));
      ctx.fillStyle = lid;
      roundRect(ctx, -w * 0.56, -h * 0.18, w * 1.12, h * 0.22, w * 0.06);
      ctx.fill();
      ctx.fillStyle = rgba(theme.garland, 0.95);
      ctx.fillRect(-w * 0.05, -h * 0.18, w * 0.1, h * 0.22);
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fillRect(-w * 0.5, -h * 0.175, w * 1.0, h * 0.02);
      // 蝴蝶结：两个缎面环 + 结心
      ctx.save();
      ctx.translate(0, -h * 0.18);
      ctx.globalAlpha = alpha * (1 - phase / 0.55);
      const bw = w * 0.30;
      [-1, 1].forEach((dir) => {
        const lg = ctx.createLinearGradient(0, 0, dir * bw, -h * 0.04);
        lg.addColorStop(0, mixHex(theme.garland, '#ffffff', 0.55));
        lg.addColorStop(1, mixHex(theme.garland, '#000000', 0.22));
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(dir * bw * 0.95, -h * 0.36, dir * bw, -h * 0.06);
        ctx.quadraticCurveTo(dir * bw * 0.62, h * 0.10, 0, 0);
        ctx.fill();
      });
      ctx.fillStyle = mixHex(theme.garland, '#ffffff', 0.4);
      ctx.beginPath(); ctx.ellipse(0, -h * 0.01, w * 0.05, h * 0.05, 0, 0, TAU); ctx.fill();
      ctx.restore();
      ctx.restore();

      if (phase > 0.02) {
        const glow = ctx.createRadialGradient(0, -h * 0.82, 0, 0, -h * 0.82, w * 1.2);
        glow.addColorStop(0, rgba(theme.warm, 0.95 * phase));
        glow.addColorStop(0.4, rgba(theme.warm, 0.3 * phase));
        glow.addColorStop(1, rgba(theme.warm, 0));
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(0, -h * 0.82, w * 1.2, 0, TAU); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
      }

      if (state.photo && phase > 0.01) {
        const orb = orbs.find((o) => o.i === i);
        const tp = orb ? projectPoint(orb.p[0], orb.p[1], orb.p[2]) : [px, py - h * 2.4, persp];
        const nowMs = performance.now();
        if (!state.flyAt) state.flyAt = nowMs;
        const ft = clamp((nowMs - state.flyAt) / 900, 0, 1);
        const e = ft * ft * (3 - 2 * ft);          // 缓入缓出
        const bigW = Math.max(96 * scale, w * 1.75) * (0.82 + 0.18 * e);
        const bigH = bigW * 1.28;
        const ornW = Math.max(26, 0.105 * camScale * tp[2]);
        const ornH = ornW * 1.24;
        const x0 = px;
        const y0 = py - h * 1.1;
        const cx2 = x0 + (tp[0] - x0) * e;
        const cy2 = y0 + (tp[1] - y0) * e - Math.sin(e * Math.PI) * h * 1.7;
        const cw2 = bigW + (ornW - bigW) * e;
        const ch2 = bigH + (ornH - bigH) * e;
        const dir = i % 2 === 0 ? -1 : 1;
        const rot2 = state.tilt * 0.05 * (1 - e) * 0.4 + dir * 0.42 * e;
        // 卡片用屏幕坐标画，先把当前 translate/rotate 复位
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        // 落到树上的挂饰：一根细金线吊着
        if (e > 0.9) {
          const ga = clamp((e - 0.9) / 0.1, 0, 1);
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = ga * 0.5;
          const gg = ctx.createRadialGradient(cx2, cy2, ornW * 0.4, cx2, cy2, ornW * 2.2);
          gg.addColorStop(0, rgba(theme.garland, 0.55));
          gg.addColorStop(1, rgba(theme.garland, 0));
          ctx.fillStyle = gg;
          ctx.beginPath(); ctx.arc(cx2, cy2, ornW * 2.2, 0, TAU); ctx.fill();
          ctx.restore();
          const a = clamp((e - 0.9) / 0.1, 0, 1);
          ctx.save();
          ctx.globalAlpha = a * 0.55;
          ctx.strokeStyle = rgba(theme.garland, 0.9);
          ctx.lineWidth = Math.max(0.5, 0.9 * dpr);
          ctx.beginPath();
          ctx.moveTo(cx2, cy2 - ch2 * 0.5);
          ctx.lineTo(cx2 + dir * 3 * dpr, cy2 - ch2 * 0.5 - ornH * 0.7);
          ctx.stroke();
          ctx.restore();
        }
        drawCardAt(ctx, state, cx2, cy2, cw2, ch2, rot2, e > 0.5 ? 1 : ft);
        ctx.restore();
        state.hit = [cx2 - cw2 / 2, cy2 - ch2 / 2, cw2, ch2];
        state.ornW = cw2;
      } else {
        state.hit = null;
      }
      ctx.restore();
    }

    // 放大查看一张照片
    if (expanded >= 0 && gifts[expanded] && gifts[expanded].photo) {
      const W = uiCanvas.width / dpr, H = uiCanvas.height / dpr;
      ctx.save();
      ctx.fillStyle = 'rgba(3,9,7,0.66)';
      ctx.fillRect(0, 0, W, H);
      const cw4 = Math.min(W * 0.62, H * 0.62 * 0.78);
      drawCardAt(ctx, gifts[expanded], W / 2, H / 2, cw4, cw4 * 1.28, 0, 1);
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = '#f6e6c8';
      ctx.font = `${12 * dpr}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('点一下收起', W / 2, H - 28 * dpr);
      ctx.restore();
    }

    // 金粉
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.age += dt;
      if (b.age > b.life) { bursts.splice(i, 1); continue; }
      b.vy -= dt * 0.42;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      const [bx, by, persp] = projectPoint(b.x, b.y, b.z);
      const k = 1 - b.age / b.life;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = k * 0.9;
      const r = b.size * camScale * persp * 3;
      const g = ctx.createRadialGradient(bx, by, 0, bx, by, r);
      g.addColorStop(0, rgba(theme.garland, 0.95));
      g.addColorStop(0.4, rgba(theme.warm, 0.5));
      g.addColorStop(1, rgba(theme.warm, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(bx, by, r, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.restore();
  }

  /* --------------------------------------------------------------- 主循环 */
  let running = false;
  let raf = 0;
  let t0 = performance.now();
  let t = 0;
  let intro = reduce ? 1 : 0;
  let scatter = 0;
  let scatterTarget = 0;
  // 四种形态的权重：tree / cloud / ring / heart
  let shapeW = new Float32Array([1, 0, 0, 0]);
  let shapeTarget = new Float32Array([1, 0, 0, 0]);
  const SHAPES = ["tree", "cloud", "ring", "heart"];
  let shapeName = "tree";
  let orbs = [];
  let scatterTimer = 0;
  let shake = 0;
  let push = 0;
  let last = performance.now();
  let acc = 0;
  let frames = 0;
  const frameTimes = [];

  function fullscreen() {
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function drawScene() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rtScene.fb);
    gl.viewport(0, 0, rtScene.w, rtScene.h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    // 夜空
    gl.useProgram(bgProg.p);
    gl.uniform2f(bgProg.uni.uRes, rtScene.w, rtScene.h);
    gl.uniform1f(bgProg.uni.uTime, t);
    gl.uniform3fv(bgProg.uni.uTop, uniforms.top);
    gl.uniform3fv(bgProg.uni.uBottom, uniforms.bottom);
    gl.uniform3fv(bgProg.uni.uHaze, uniforms.haze);
    fullscreen();

    // 极光
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(auroraProg.p);
    gl.uniform1f(auroraProg.uni.uTime, t);
    gl.uniform3fv(auroraProg.uni.uC1, uniforms.c1);
    gl.uniform3fv(auroraProg.uni.uC2, uniforms.c2);
    gl.uniform3fv(auroraProg.uni.uC3, uniforms.c3);
    gl.uniform1f(auroraProg.uni.uIntensity, 0.46 + 0.06 * Math.sin(t * 0.35));
    gl.uniform2f(auroraProg.uni.uRes, rtScene.w, rtScene.h);
    fullscreen();

    // 地面光斑
    gl.useProgram(glowProg.p);
    gl.uniform3fv(glowProg.uni.uColor, uniforms.warm);
    gl.uniform1f(glowProg.uni.uAlpha, 0.3);
    fullscreen();

    // 粒子
    updateCamera();
    gl.useProgram(pProg.p);
    gl.uniformMatrix4fv(pProg.uni.uView, false, viewMat);
    gl.uniformMatrix4fv(pProg.uni.uProj, false, projMat);
    gl.uniform1f(pProg.uni.uPxPerUnit, camScale * dpr);
    gl.uniform1f(pProg.uni.uProgress, intro);
    gl.uniform1f(pProg.uni.uTime, t);
    gl.uniform1f(pProg.uni.uPointScale, quality < 1 ? 1.25 : 1.0);
    gl.uniform1f(pProg.uni.uAlpha, 1.32);
    gl.uniform1f(pProg.uni.uScatter, scatter);
    gl.uniform1f(pProg.uni.uScatterSpread, 1.25);
    gl.uniform4fv(pProg.uni.uShapeW, shapeW);

    gl.bindVertexArray(P.vao);
    gl.drawArrays(gl.POINTS, 0, P.count);

    // 地面上的倒影：同一批粒子镜像 + 低透明度
    gl.uniform1f(pProg.uni.uMirror, 1.0);
    gl.uniform1f(pProg.uni.uAlpha, 0.10);
    gl.drawArrays(gl.POINTS, 0, P.count);
    gl.uniform1f(pProg.uni.uMirror, 0.0);

    // 雪：位置在 CPU 更新
    gl.bindVertexArray(snow.vao);
    gl.uniform1f(pProg.uni.uProgress, 1.0);
    gl.uniform1f(pProg.uni.uAlpha, 0.45);
    gl.drawArrays(gl.POINTS, 0, SNOW_N);

    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function bloomPass() {
    // 亮度提取 + 降采样到 1/2
    gl.bindFramebuffer(gl.FRAMEBUFFER, rtHalfA.fb);
    gl.viewport(0, 0, rtHalfA.w, rtHalfA.h);
    gl.useProgram(brightProg.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rtScene.tex);
    gl.uniform1i(brightProg.uni.uTex, 0);
    gl.uniform2f(brightProg.uni.uTexel, 1 / rtScene.w, 1 / rtScene.h);
    gl.uniform1f(brightProg.uni.uThreshold, 0.58);
    fullscreen();

    // 横向模糊
    gl.bindFramebuffer(gl.FRAMEBUFFER, rtHalfB.fb);
    gl.viewport(0, 0, rtHalfB.w, rtHalfB.h);
    gl.useProgram(blurProg.p);
    gl.bindTexture(gl.TEXTURE_2D, rtHalfA.tex);
    gl.uniform1i(blurProg.uni.uTex, 0);
    gl.uniform2f(blurProg.uni.uDir, 1.4 / rtHalfB.w, 0);
    fullscreen();

    // 纵向模糊
    gl.bindFramebuffer(gl.FRAMEBUFFER, rtHalfA.fb);
    gl.viewport(0, 0, rtHalfA.w, rtHalfA.h);
    gl.bindTexture(gl.TEXTURE_2D, rtHalfB.tex);
    gl.uniform2f(blurProg.uni.uDir, 0, 1.4 / rtHalfA.h);
    fullscreen();

    // 再降到 1/4 做一次，得到更宽的辉光
    gl.bindFramebuffer(gl.FRAMEBUFFER, rtQuartA.fb);
    gl.viewport(0, 0, rtQuartA.w, rtQuartA.h);
    gl.useProgram(brightProg.p);
    gl.bindTexture(gl.TEXTURE_2D, rtHalfA.tex);
    gl.uniform1i(brightProg.uni.uTex, 0);
    gl.uniform2f(brightProg.uni.uTexel, 1 / rtHalfA.w, 1 / rtHalfA.h);
    gl.uniform1f(brightProg.uni.uThreshold, 0.0);
    fullscreen();

    gl.bindFramebuffer(gl.FRAMEBUFFER, rtQuartB.fb);
    gl.viewport(0, 0, rtQuartB.w, rtQuartB.h);
    gl.useProgram(blurProg.p);
    gl.bindTexture(gl.TEXTURE_2D, rtQuartA.tex);
    gl.uniform2f(blurProg.uni.uDir, 1.5 / rtQuartB.w, 0);
    fullscreen();

    gl.bindFramebuffer(gl.FRAMEBUFFER, rtQuartA.fb);
    gl.viewport(0, 0, rtQuartA.w, rtQuartA.h);
    gl.bindTexture(gl.TEXTURE_2D, rtQuartB.tex);
    gl.uniform2f(blurProg.uni.uDir, 0, 1.5 / rtQuartA.h);
    fullscreen();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function composite() {
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.useProgram(compProg.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rtScene.tex);
    gl.uniform1i(compProg.uni.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, rtHalfA.tex);
    gl.uniform1i(compProg.uni.uBloom1, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, rtQuartA.tex);
    gl.uniform1i(compProg.uni.uBloom2, 2);
    gl.uniform1f(compProg.uni.uTime, t);
    gl.uniform1f(compProg.uni.uBloom, 0.46);
    gl.uniform1f(compProg.uni.uExposure, 1.06);
    gl.uniform2f(compProg.uni.uRes, glCanvas.width, glCanvas.height);
    fullscreen();
    gl.activeTexture(gl.TEXTURE0);
  }

  function stepSnow(dt) {
    const arr = snow.pos;
    for (let i = 0; i < SNOW_N; i++) {
      const y = arr[i * 3 + 1] + snow.vel[i * 3 + 1] * dt;
      arr[i * 3] += (snow.vel[i * 3] + Math.sin(t * 0.5 + i) * 0.004) * dt;
      arr[i * 3 + 1] = y < -0.12 ? 1.35 : y;
      arr[i * 3 + 2] += snow.vel[i * 3 + 2] * dt;
    }
    gl.bindVertexArray(snow.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, snow.bufs[0]);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, arr);
    gl.bindVertexArray(null);
  }

  function frame(now) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t = (now - t0) / 1000;
    if (!reduce && intro < 1) intro = Math.min(1, intro + dt / 2.6);
    if (reduce) intro = 1;

    // 散开量用弹簧逼近，看起来像被"吹开"而不是瞬间切换
    scatter += (scatterTarget - scatter) * Math.min(1, dt * 6.5);
    // 形态切换同样平滑过渡
    const kw = Math.min(1, dt * 3.2);
    for (let i = 0; i < 4; i++) shapeW[i] += (shapeTarget[i] - shapeW[i]) * kw;
    push = Math.max(0, push - dt * 0.85);
    shake *= Math.pow(0.02, dt);

    updateCamera();
    stepSnow(dt);
    drawScene();
    bloomPass();
    composite();
    drawGiftLayer(dt);

    acc += dt; frames++;
    if (acc > 0.5) {
      const fps = frames / acc;
      frameTimes.push(now);
      while (frameTimes.length && now - frameTimes[0] > 4000) frameTimes.shift();
      quality = clamp(fps / 40, 0.6, 1);
      if (statsCb) statsCb({ fps: Math.round(fps), particles: P.count, intro, quality });
      acc = 0; frames = 0;
    }
    if (!allOpenFired && photoCount > 0 && openedCount() >= photoCount) {
      allOpenFired = true;
      opts.onAllOpen && opts.onAllOpen();
    }
  }

  /* --------------------------------------------------------- 交互 */
  function tapAt(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (expanded >= 0) {
      expanded = -1;
      return 'collapse';
    }
    for (let i = gifts.length - 1; i >= 0; i--) {
      const g = gifts[i];
      const h = g && g.hit;
      if (h && x >= h[0] && x <= h[0] + h[2] && y >= h[1] && y <= h[1] + h[3] && g.phase > 0.5) {
        if ((g.ornW || 0) > 120) { expanded = i; return 'expand'; }
      }
    }
    for (let i = gifts.length - 1; i >= 0; i--) {
      const g = gifts[i];
      const h = g && g.hit;
      if (!h) continue;
      const inBox = x >= h[0] && x <= h[0] + h[2] && y >= h[1] && y <= h[1] + h[3];
      if (!inBox) continue;
      // 已经拆开过：点照片就打开大图（外面用 DOM 浮层，停住不消失）
      if (g.phase > 0.5 && g.photo) {
        opts.onPhotoTap && opts.onPhotoTap(i, g.photo);
        return 'photo';
      }
      closeGift(i);
      return 'card';
    }
    for (const orb of orbs) {
      if (!orb.hit) continue;
      const dx = x - orb.hit[0], dy = y - orb.hit[1];
      if (dx * dx + dy * dy <= orb.hit[2] * orb.hit[2]) {
        // 已经拆开过：直接看大图（照片球点一下就停住）
        const g = gifts[orb.i];
        if (g && g.phase > 0.5 && g.photo) {
          opts.onPhotoTap && opts.onPhotoTap(orb.i, g.photo);
          return 'photo';
        }
        if (openGift(orb.i)) { opts.onSceneTap && opts.onSceneTap(orb.i); return 'orb'; }
      }
    }
    for (let i = gifts.length - 1; i >= 0; i--) {
      const g = layout.gifts[i];
      const [px, py, persp] = projectPoint(g.p[0], g.p[1], g.p[2]);
      const w = g.s * camScale * persp * 1.7;
      if (Math.abs(x - px) < w * 0.7 && y > py - w * 1.8 && y < py + w * 0.5) {
        if (toggleGift(i)) {
          opts.onSceneTap && opts.onSceneTap(i);
          return 'gift';
        }
      }
    }
    // 点在空白处：整棵树散成星尘再聚回来
    fireworks();
    return 'burst';
  }

  function fireworks() {
    scatterTarget = 1;
    push = 1;
    shake = 1;
    for (let k = 0; k < 7; k++) {
      const a = Math.random() * TAU;
      const r = 0.18 + Math.random() * 0.5;
      spawnBurst([Math.cos(a) * r, 0.3 + Math.random() * 0.7, Math.sin(a) * r], 24);
    }
    clearTimeout(scatterTimer);
    scatterTimer = setTimeout(() => { scatterTarget = 0; }, 1450);
  }

  /* --------------------------------------------------------- 对外接口 */
  const scene = {
    start() {
      if (running) return;
      running = true;
      last = performance.now();
      t0 = performance.now();
      raf = requestAnimationFrame(frame);
    },
    stop() { running = false; cancelAnimationFrame(raf); },
    resize,
    restartIntro() { t0 = performance.now(); intro = reduce ? 1 : 0; },
    skipIntro() { intro = 1; t0 = performance.now() - 20000; },
    setTheme(next) { applyTheme(next); },
    setQuality(q) { quality = q; },
    setPhotos,
    openGift, closeGift, toggleGift, openNext, openAll, closeAll,
    isOpened,
    get openedCount() { return openedCount(); },
    photoCount: () => photoCount,
    tapAt,
    // 注意：orbit 是"增量"（每帧都在原来的基础上加），只能用于拖拽这种逐帧事件。
    // 手势每帧都会调用，必须用 setOrbit 的"绝对"语义，否则会一帧一帧累加成飞转。
    orbit(dyaw, dpitch) { cam.targetYaw += dyaw; cam.targetPitch = clamp(cam.targetPitch + dpitch, -0.45, 0.55); },
    setOrbit(dyaw, dpitch) {
      cam.targetYaw = cam.baseYaw + dyaw;
      cam.targetPitch = clamp(cam.basePitch + dpitch, -0.45, 0.55);
    },
    getOrbit() { return [cam.targetYaw, cam.targetPitch]; },
    zoomBy(f) { cam.targetZoom = clamp(cam.targetZoom * f, 0.5, 2.4); },
    setZoom(z) { cam.targetZoom = clamp(z, 0.5, 2.4); },
    getZoom() { return cam.targetZoom; },
    spawnBurstAt(p) { spawnBurst(p, 22); },
    setScatter(v) { scatterTarget = clamp(v, 0, 1); },
    setShape(name, instant) {
      const i = SHAPES.indexOf(name);
      if (i < 0) return false;
      shapeName = name;
      shapeTarget = new Float32Array([0, 0, 0, 0]);
      shapeTarget[i] = 1;
      if (instant) shapeW.set(shapeTarget);
      scatterTarget = 0;
      try { window.dispatchEvent(new CustomEvent('xmas:shape', { detail: { name } })); } catch (e) {}
      return true;
    },
    getShape() { return shapeName; },
    expandGift(i) { if (gifts[i] && gifts[i].photo) { expanded = i; return true; } return false; },
    collapse() { expanded = -1; },
    debug() {
      return gifts.map((g, i) => g && {
        i, phase: Number((g.phase || 0).toFixed(2)), fly: g.flyAt ? 1 : 0,
        photo: !!g.photo, img: !!(g.img && g.img.complete && g.img.naturalWidth),
        hit: g.hit ? g.hit.map((v) => Math.round(v)) : null, ornW: Math.round(g.ornW || 0),
      });
    },
    fireworks,
    addYaw(d) { cam.targetYaw += d; },
    get scatter() { return scatter; },
    get isGL() { return true; },
    dispose() {
      scene.stop();
      [rtScene, rtHalfA, rtHalfB, rtQuartA, rtQuartB].forEach(freeTarget);
      glCanvas.remove();
      uiCanvas.remove();
    },
  };

  /* --------------------------------------------------------- 初始化 */
  resize();
  buildParticles();
  buildSnow();
  window.addEventListener('resize', resize);

  // 拖拽旋转 / 滚轮缩放 / 点击
  let dragging = false;
  let lastX = 0, lastY = 0, moved = 0;
  uiCanvas.style.pointerEvents = 'auto';
  uiCanvas.addEventListener('pointerdown', (e) => {
    dragging = true; moved = 0;
    lastX = e.clientX; lastY = e.clientY;
    uiCanvas.setPointerCapture(e.pointerId);
  });
  uiCanvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    cam.targetYaw += dx * 0.0045;
    cam.targetPitch = clamp(cam.targetPitch + dy * 0.0022, -0.45, 0.55);
  });
  uiCanvas.addEventListener('pointerup', (e) => {
    dragging = false;
    try { uiCanvas.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (moved < 8) tapAt(e.clientX, e.clientY);
  });
  uiCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    scene.zoomBy(e.deltaY > 0 ? 0.92 : 1.08);
  }, { passive: false });

  return scene;
}

// Stills to Log: one picture at a time, in its own thread of the window. The picture is decoded as
// its file holds it (no colour management, turned the way the camera held it), every pixel goes
// through the 709-to-Log LUT on the graphics card at full size, and the result is encoded again:
// JPEG at quality 95, or PNG. The same LUT arithmetic as Video out, so a still and a clip through the
// same LUT match. Nothing here touches video.
'use strict';

const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D picture;
uniform sampler3D lut;
uniform bool inputLegal;  // the LUT wants video levels: the picture (full range) is squeezed first
uniform bool outputLegal; // the LUT gives video levels: expanded, as a picture file is full range
uniform vec3 domainMin, domainMax;
uniform float size;
in vec2 uv;
out vec4 color;
void main() {
  vec4 px = texture(picture, uv);
  vec3 c = px.rgb;
  if (inputLegal) c = (c * 219.0 + 16.0) / 255.0;
  vec3 t = clamp((c - domainMin) / (domainMax - domainMin), 0.0, 1.0);
  c = texture(lut, t * ((size - 1.0) / size) + 0.5 / size).rgb;
  if (outputLegal) c = (c * 255.0 - 16.0) / 219.0;
  color = vec4(clamp(c, 0.0, 1.0), px.a);
}`;

onmessage = async (e) => {
  const { id, bytes, type, lut } = e.data;
  try {
    const out = await convert(bytes, type, lut);
    postMessage({ id, bytes: out }, [out]);
  } catch (err) {
    postMessage({ id, error: err.message || String(err) });
  }
};

async function convert(bytes, type, lut) {
  const pic = await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none', imageOrientation: 'from-image' });
  const { width, height } = pic;
  const canvas = new OffscreenCanvas(width, height);
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 is not available on this computer, so the LUT cannot be applied');
  const most = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (width > most || height > most) throw new Error(`the picture is ${width}x${height}; this graphics card takes at most ${most}x${most}`);
  const shader = (kind, src) => {
    const s = gl.createShader(kind);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader did not compile');
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'shader did not link');
  gl.useProgram(prog);
  const u = (n) => gl.getUniformLocation(prog, n);
  gl.uniform1i(u('picture'), 0);
  gl.uniform1i(u('lut'), 1);
  gl.uniform1i(u('inputLegal'), lut.input === 'legal' ? 1 : 0);
  gl.uniform1i(u('outputLegal'), lut.output === 'legal' ? 1 : 0);
  gl.uniform3fv(u('domainMin'), lut.min);
  gl.uniform3fv(u('domainMax'), lut.max);
  gl.uniform1f(u('size'), lut.size);
  gl.bindVertexArray(gl.createVertexArray());
  const params = (target) => { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(target, k, v); };
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
  params(gl.TEXTURE_3D);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  params(gl.TEXTURE_2D);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pic);
  pic.close();
  gl.viewport(0, 0, width, height);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const err = gl.getError();
  if (err) throw new Error(`the graphics card could not convert it (error ${err})`);
  const blob = await canvas.convertToBlob(type === 'image/jpeg' ? { type, quality: 0.95 } : { type: 'image/png' });
  return blob.arrayBuffer();
}

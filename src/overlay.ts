import type { Frame } from './data'

// Paints the global forecast into a web-mercator canvas that the map drapes over the globe.
const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p*.5+.5; gl_Position = vec4(p,0,1); }`
const FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D a, b; uniform float mixT, cover, fall, depthMode;
vec3 ramp(float d){ // metres
  vec3 c = mix(vec3(.80,.93,.98), vec3(.55,.78,.96), smoothstep(.05,.3,d));
  c = mix(c, vec3(.27,.53,.90), smoothstep(.3,1.,d));
  c = mix(c, vec3(.32,.28,.75), smoothstep(1.,2.,d));
  return mix(c, vec3(.48,.13,.55), smoothstep(2.,4.,d)); }
void main(){
  float y = 3.14159265*(2.*uv.y-1.), lat = atan(sinh(y));
  vec2 s = vec2((uv.x*1440.+.5)/1440., ((.5-lat/3.14159265)*720.+.5)/721.);
  vec2 v = mix(texture(a,s).rg, texture(b,s).rg, mixT);
  float d = 4.*v.r*v.r, r = 6.*v.g*v.g;
  float ca = smoothstep(.004,.16,d)*.94*cover;
  vec3 col = mix(vec3(.97,.985,1.), ramp(d), depthMode);
  float fa = smoothstep(.04,1.3,r)*.88*fall;
  vec3 fc = mix(vec3(1.,.42,.62), vec3(.85,.05,.33), smoothstep(.8,4.,r));
  float al = fa + ca*(1.-fa);
  o = vec4(fc*fa + col*ca*(1.-fa), al); }`

export class Overlay {
  canvas = document.createElement('canvas')
  private gl: WebGL2RenderingContext
  private u: Record<string, WebGLUniformLocation | null> = {}
  private tex: WebGLTexture[]
  private held: (Frame | undefined)[] = []
  constructor(size: number) {
    this.canvas.width = this.canvas.height = size
    const gl = this.gl = this.canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: true })!
    const prog = gl.createProgram()!
    for (const [t, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const) {
      const s = gl.createShader(t)!; gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)!)
    }
    gl.linkProgram(prog); gl.useProgram(prog)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    for (const n of ['a', 'b', 'mixT', 'cover', 'fall', 'depthMode']) this.u[n] = gl.getUniformLocation(prog, n)
    this.tex = [0, 1].map(() => {
      const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, t)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      return t
    })
  }
  draw(a: Frame, b: Frame, mix: number, o: { cover: number; fall: number; depth: boolean }) {
    const gl = this.gl
    if (this.held[1] === a && this.held[0] !== a) { this.held.reverse(); this.tex.reverse() }
    ;[a, b].forEach((f, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.tex[i])
      if (this.held[i] !== f) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f.bmp); this.held[i] = f }
    })
    gl.uniform1i(this.u.a, 0); gl.uniform1i(this.u.b, 1); gl.uniform1f(this.u.mixT, mix)
    gl.uniform1f(this.u.cover, o.cover); gl.uniform1f(this.u.fall, o.fall); gl.uniform1f(this.u.depthMode, +o.depth)
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
}

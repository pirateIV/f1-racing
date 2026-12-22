export const COMMON_GLSL = `
uniform sampler2D uSky,uRidge;
uniform float uShutter;
uniform vec3 uSun;
uniform float uNight;
uniform float uSignal;
uniform float uTime;
uniform float uTunnel;
uniform float uMeters;
uniform float uMotion;
const vec3 amber=vec3(1.,.395,.115);
const vec3 skyBlue=vec3(.21,.42,.79);
float sat(float a){return clamp(a,0.,1.);}
float hash(vec2 p){vec3 p3=fract(vec3(p.xyx)*.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
vec3 air(vec3 color,vec3 p){
  vec3 v=p-cameraPosition;
  float dist=length(v);
  float luminous=pow(max(0.,dot(v/dist,uSun)),5.);
  vec3 fog=mix(vec3(.227,.248,.302),vec3(.938,.283,.088),luminous);
  fog=mix(fog,vec3(.019,.057,.131),uNight);
  fog=mix(fog,vec3(.07,.14,.22),uTunnel);
  float a=1.-exp(-dist*(.00092+uTunnel*.0041));
  return mix(color,fog,a);
}
vec3 sky(vec3 d){
  float theta=atan(d.x,d.z);
  float lon=atan(sin(theta+.199),cos(theta+.199));
  float elevation=asin(clamp(d.y,-1.,1.));
  float h=.202+elevation/.64;
  float strip=1.-abs(mod(.5-lon/1.347,2.)-1.);
  // Overlap the two horizon plates in angular space. The reverse view is
  // centred over the headlands with no repeated skyline or mirrored sun.
  float back=atan(-sin(lon),-cos(lon));
  float ridge=.5-.182*back-.083*sin(back*1.213);
  float blend=smoothstep(.553,.792,abs(lon));
  vec3 rgb=texture2D(uSky,vec2(clamp(strip,.005,.995),clamp(h,.013,.993))).rgb;
  float h2=.16+elevation/1.04;
  rgb=mix(rgb,texture2D(uRidge,vec2(clamp(ridge,.001,.999),clamp(h2,.013,.989))).rgb,blend);
  h=mix(h,h2,blend);
  rgb=pow(rgb,vec3(2.2));
  rgb*=1.36;
  rgb=mix(rgb,vec3(.09,.152,.22),smoothstep(.83,1.24,h));
  rgb=mix(rgb,vec3(.046,.088,.16),smoothstep(.60,1.48,elevation));
  float sun=distance(d,uSun);
  rgb+=vec3(1.,.49,.179)*(.036/(.022+sun)+.27*exp(-sun*11.)+6.*exp(-sun*sun*1700.));
  rgb+=vec3(5.,3.5,1.7)*(1.-smoothstep(.008,.010,sun));
  return mix(rgb,rgb*vec3(.095,.24,.53)+vec3(.004,.013,.028),uNight);
}
`;

export const SKY_VERT = `
varying vec3 direction;
void main(){
  direction=position;
  vec4 p=projectionMatrix*viewMatrix*vec4(cameraPosition+position,1.);
  gl_Position=p.xyww;
}`;

export const SKY_FRAG = `
varying vec3 direction;
${COMMON_GLSL}
void main(){gl_FragColor=vec4(sky(normalize(direction)),1.);}`;

export const CITY_VERT = `
attribute vec4 surface;
varying vec4 surf;
varying vec3 P,N,L;
void main(){
  mat4 world=modelMatrix*instanceMatrix;
  P=(world*vec4(position,1.)).xyz;
  vec3 dims=vec3(length(world[0].xyz),length(world[1].xyz),length(world[2].xyz));
  N=normalize(mat3(world)*(normal/(dims*dims)));
  L=surface.a>=12.?position:position*dims;
  surf=surface;
  gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
}`;

export const CITY_FRAG = `
varying vec4 surf;
varying vec3 P,N,L;
${COMMON_GLSL}
void main(){
  vec3 n=normalize(N), v=normalize(cameraPosition-P),r=reflect(-v,n);
  float day=1.-uNight;
  float diffuse=max(dot(n,uSun),0.);
  float f=pow(1.-max(dot(n,v),0.),4.);
  float type=surf.a;
  vec3 key=vec3(2.8,1.13,.51)*diffuse;
  vec3 ambient=vec3(.296,.361,.505)*(.91+.66*n.y);
  vec3 color=surf.rgb*((ambient+key)*mix(.19,1.,day));
  color+=vec3(.052,.067,.085)*f*mix(.24,1.,day);
  if(type>.5&&type<1.5)color=surf.rgb;
  if(type>1.5&&type<2.5){
    // Window mullions, structural bays, louvres and individually lit offices.
    vec2 st=vec2(abs(n.x)>.7?L.z:L.x,P.y);
    vec2 cell=st/vec2(1.84,3.48);
    vec2 q=fract(cell);
    float salt=dot(surf.rgb,vec3(123.,431.,234.));
    float id=hash(floor(cell)+salt);
    float floorId=hash(vec2(floor(cell.y),salt));
    float lintel=step(.28,q.y)*step(.066,q.x)*step(q.x,.973);
    float pane=step(.032,fract(cell.x*2.))*step(.075,fract(cell.y*2.));
    float light=step(.936-.214*uNight-.19*floorId,id);
    float band=step(.06,fract(cell.x/5.));
    float flare=pow(sat(dot(r,uSun)),72.);
    vec3 reflected=mix(vec3(.102,.138,.205),vec3(.78,.28,.12),pow(sat(dot(r,uSun)),6.));
    reflected*=mix(.14,1.,day);
    color*=.55;
    color+=lintel*(reflected*(.47+f)*(.26+.41*id)+amber*flare*day*.72)*(.7+.3*pane);
    color+=.025*step(.935,q.y);
    color+=lintel*band*light*(.067+.57*floorId*floorId)*(.45+.55*pane)*mix(vec3(1.,.625,.29),vec3(.53,.82,1.),step(.66,floorId));
    color*=.58+.42*band;
    color*=.74+.26*step(.039,fract(cell.y/6.));
    color+=.061*step(.95,fract(cell.x/3.))*skyBlue*lintel;
    color*=.26+.74*smoothstep(-6.,49.,P.y);
  }
  if(type>2.5&&type<3.5){
    color*=.91+.125*hash(floor(P.xz*13.+P.y*51.));
    color*=.62+.38*smoothstep(-7.,27.,P.y);
  }
  if(type>3.5&&type<4.5){
    color=mix(surf.rgb*.066,surf.rgb*.23,.5+.5*sin(P.z*3.));
    color+=vec3(.027,.055,.11)*f;
  }
  if(type>4.5&&type<5.5){
    color=surf.rgb*(.93+.06*sin(P.y*32.))*(.68+.32*sin(P.z*.14+P.x*.21+uTime*1.62));
  }
  if(type>=12.){
    float variant=type-12.;
    vec3 face=mix(vec3(.225,.093,.061),vec3(.757,.454,.247),variant*.25);
    if(L.y>.181)color=face*(key+ambient)*.81*(1.-.805*uNight);
    if(L.y>.362&&variant<3.)color=surf.rgb*(key+ambient*1.45)*day;
    if(L.y>.389&&variant>=3.)color=vec3(.035,.027,.023)*day;
    if(abs(L.y-.028)<.034&&variant>2.5)color+=vec3(.28,.24,.21)*day;
    color*=.52+.48*smoothstep(-.48,.211,L.y);
    color+=vec3(.052,.077,.102)*(.25+sat(n.y))*(.29+uNight);
  }
  else if(type>6.5)color=surf.rgb*(uSignal>=type-6.01?8.5:.047);
  else if(type>5.5)color+=vec3(.5,.07,.014)*(.18+.82*diffuse)*day;
  gl_FragColor=vec4(air(color,P),1.);
}`;

export const ROAD_VERT = `
varying vec3 P,N;
varying vec2 coord;
varying vec4 refl;
uniform mat4 uMirror;
void main(){
  P=position;N=normal;coord=uv;refl=uMirror*vec4(P,1.);
  gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
}`;

export const ROAD_FRAG = `
varying vec3 P,N;
varying vec2 coord;
varying vec4 refl;
uniform sampler2D uReflection;
uniform sampler2D uNoise;
uniform vec3 uCars[6];
uniform vec3 uDirs[6];
uniform float uReflect;
${COMMON_GLSL}
float stripe(float x,float w){return 1.-smoothstep(w-fwidth(x)*.56,w+fwidth(x)*.56,abs(x));}
void main(){
  vec3 delta=cameraPosition-P;
  vec3 v=normalize(delta);
  float dist=length(delta);
  vec2 moving=coord+vec2(0.,uMotion);
  float x=coord.x,y=moving.y;
  float ax=abs(x);
  vec3 g=texture2D(uNoise,moving*.43).rgb;
  vec3 g2=texture2D(uNoise,moving*vec2(.087,.022)).rgb;
  vec3 rough=texture2D(uNoise,moving*vec2(.028,.017)).rgb;
  vec3 n=normalize(N);
  float facing=clamp(dot(v,n),0.,1.);
  float shine=pow(1.-facing,3.);
  vec3 reflected=reflect(-v,n);
  float tire=abs(fract((x+.085*sin(y*.05))*.256+.5)-.5);
  float rubber=1.-smoothstep(.034,.128,abs(tire-.212));
  vec3 asphalt=mix(vec3(.021,.025,.036),vec3(.133,.131,.148),g.x*g.x);
  asphalt*=.79+g2.g*.38-.17*rubber;
  float dash=stripe(ax-3.23,.052)*step(.48,fract(y/9.));
  float edge=stripe(ax-8.33,.103);
  float edge2=stripe(ax-8.64,.027);
  float seam=stripe(fract(y/33.)-.5,.0012);
  float curb=step(8.8,ax);
  float start=(1.-step(1.,coord.y))*mod(floor(x*2.)+floor(y*2.),2.);
  float paint=max(max(max(dash,edge),edge2),start);
  asphalt=mix(asphalt,vec3(.46,.46,.435),paint*(.42+g.y*.51));
  asphalt=mix(asphalt,mix(vec3(.58,.047,.012),vec3(.58,.56,.49),step(.54,fract(y/4.6))),curb);
  asphalt*=1.-seam*.48;
  float illum=1.-uTunnel*.7-uNight*.43;
  vec3 light=vec3(.6,.73,1.04)*illum+vec3(.66,.28,.095)*pow(sat(dot(-v,uSun)),4.)*(1.-uTunnel)*(1.-uNight);
  float grains=(g.r-.5)*.12+(g2.b-.5)*.23;
  vec3 base=asphalt*light*(.82+grains*1.8);
  vec2 uv=refl.xy/refl.w*.5+.5;
  float wetness=.4+.51*rough.y+.2*g2.y;
  vec2 jitter=(g.rg-.5)*vec2(.0024,.018)+(g2.br-.5)*vec2(.0018,.006);
  jitter*=clamp(10./dist,.13,1.);
  vec3 spec=texture2D(uReflection,clamp(uv+jitter,.001,.999)).rgb;
  float visible=smoothstep(.0,.07,min(min(uv.x,uv.y),min(1.-uv.x,1.-uv.y)))*uReflect;
  spec=mix(vec3(.121,.137,.197)*illum,spec,visible);
  float specWeight=(.081+.43*shine)*wetness*(1.-paint*.75)*(1.-.1*rubber);
  base+=spec*specWeight*(.78+.33*g.x);
  float sun=sat(dot(reflected,uSun));
  base+=vec3(.93,.299,.072)*pow(sun,123.)*shine*(.36+g.g)*(1.-uTunnel)*(1.-uNight);
  float shadow=1.;
  for(int i=0;i<6;i++){
    vec3 a=P-uCars[i];vec3 dir=uDirs[i];
    vec2 q=vec2(dot(a,vec3(-dir.z,0.,dir.x)),dot(a,dir));
    float core=length(q*vec2(.697,.274));
    shadow*=mix(.062,1.,smoothstep(.51,1.14,core));
    float wheel=length(vec2(abs(q.x)-.821,min(abs(q.y+1.928),abs(q.y-1.66)))*vec2(3.16,1.86));
    shadow*=mix(.08,1.,smoothstep(.11,1.56,wheel));
    vec3 b=a+uSun*1.21;
    shadow*=.52+.48*smoothstep(.3,1.41,length(vec2(dot(b,vec3(-dir.z,0.,dir.x))*.72,dot(b,dir)*.304)));
  }
  base*=shadow;
  vec3 toCar=P-uCars[0];
  vec3 cd=uDirs[0];
  float taillight=abs(dot(toCar,vec3(-cd.z,0.,cd.x)));
  float rear=-dot(toCar,cd);
  base+=vec3(.52,.012,.002)*exp(-taillight*5.3-abs(rear-2.77)*1.45)*(.27+.73*g.b);
  base*=.58+.42*smoothstep(0.,1.9,9.45-ax);
  base+=vec3(.005,.026,.044)*pow(max(0.,1.-abs(ax-8.88)*.63),2.);
  gl_FragColor=vec4(air(base,P),1.);
}`;

export const CAR_VERT = `
attribute float occlusion;
attribute vec4 lacquer;
attribute vec4 properties;
varying vec3 P,N,local;
varying vec4 albedo,params;
varying float aoBake;
uniform vec3 uPaint;
uniform float uRoll;
uniform float uSteer;
uniform float uWheel;
void main(){
  vec3 pos=position;
  vec3 n=normal;
  if(uWheel>.5){
    float a=uRoll;
    mat2 turn=mat2(cos(a),sin(a),-sin(a),cos(a));
    pos.yz=turn*pos.yz;
    n.yz=turn*n.yz;
    if(uWheel<1.5){
      turn=mat2(cos(uSteer),sin(uSteer),-sin(uSteer),cos(uSteer));
      pos.xz=turn*pos.xz;n.xz=turn*n.xz;
    }
  }
  local=pos;
  P=(modelMatrix*vec4(pos,1.)).xyz;
  N=normalize(mat3(modelMatrix)*n);
  albedo=vec4(mix(lacquer.rgb,uPaint,properties.a),lacquer.a);
  params=properties;aoBake=occlusion;
  gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
}`;

export const CAR_FRAG = `
varying vec3 P,N,local;
varying vec4 albedo,params;
varying float aoBake;
uniform float uWheel;
uniform float uSpeed;
${COMMON_GLSL}
vec3 showroom(vec3 r,float rough){
  float day=1.-uNight;
  float edge=.025+.17*rough;
  float skyline=smoothstep(-.09-edge,.12+edge,r.y);
  vec3 color=mix(vec3(.075,.076,.081),vec3(.38,.51,.76),skyline);
  float facing=pow(sat(dot(uSun,r)),4.);
  color+=vec3(1.6,.49,.135)*facing*skyline;
  float strip=1.-smoothstep(.015,.12+edge,abs(r.y-.09));
  color+=strip*vec3(1.,.78,.55)*(.48+facing);
  float block=sin(r.z*13.+r.x*3.+uMeters*.045);
  color*=.68+.32*smoothstep(-.11,.43+edge,block);
  color*=.36+.64*day;
  color=mix(color,vec3(.012,.03,.058),uTunnel*.95);
  float bar=1.-smoothstep(.025,.064+rough*.25,abs(abs(r.x)-.71)+.11*abs(r.y-.48));
  color+=bar*vec3(.82,1.3,1.82)*(.86+2.*uTunnel);
  float softbox=pow(sat(dot(r,normalize(vec3(-.53,.77,.27)))),14.);
  color+=vec3(1.9,2.38,3.35)*softbox*(1.-.43*uTunnel);
  color+=vec3(1.8,1.47,1.13)*pow(sat(dot(r,normalize(vec3(-.95,.22,-.29)))),32.);
  float passing=pow(.5+.5*cos((uMeters+P.z*.13)*.384),6.);
  color+=passing*vec3(.85,1.06,1.28)*pow(sat(r.y),5.)*(.6+3.*uTunnel);
  return color;
}
void main(){
  vec3 v=normalize(cameraPosition-P);
  vec3 n=normalize(N);
  if(!gl_FrontFacing)n=-n;
  vec3 r=reflect(-v,n);
  float ndv=sat(dot(n,v));
  float metallic=params.r,rough=albedo.a,emit=params.g;
  float coat=params.b;
  vec3 base=albedo.rgb;
  if(uWheel>.5){
    float radius=length(local.yz);
    float moving=smoothstep(.061,.37,uSpeed*uShutter);
    if(radius>.258&&radius<.308&&abs(local.x)>.12)
      base=mix(base,vec3(.056,.049,.048),moving*.945);
    if(radius>.331) {
      float grain=hash(floor(vec2(local.x*1325.,radius*590.)));
      base*=.76+.46*grain;
    }
  }
  float height=local.y+step(.5,uWheel)*.362;
  float ao=.18+.82*smoothstep(-.01,.365,height);
  float edge=pow(1.-ndv,4.);
  vec3 hemi=mix(vec3(.19,.129,.108),vec3(.89,1.06,1.35),.5+.5*n.y);
  vec3 key=vec3(2.15,1.23,.67)*max(0.,dot(n,uSun));
  vec3 soft=vec3(.66,.66,.72)*max(0.,dot(n,normalize(vec3(-.84,.55,-.42))));
  vec3 fill=mix(hemi+key+soft,hemi*vec3(.24,.31,.58)+soft*.5,uNight);
  fill=mix(fill,hemi*vec3(.45,.61,.9)+soft*.48,uTunnel);
  vec3 color=base*fill*(1.-metallic*.66);
  vec3 f0=mix(vec3(.021+coat*.031),base,metallic);
  vec3 F=mix(f0,vec3(.74),edge);
  vec3 env=showroom(r,rough);
  // Reflections follow the azimuth of the bay and the lights along the
  // elevated road. The clear coat carries more detail than the rubber.
  float clear=smoothstep(.12,.85,coat);
  if(clear>.01){
    float noon=(1.-uTunnel)*(1.-uNight);
    vec3 reflectedSky=sky(r);
    vec3 plate=reflectedSky*1.16+vec3(.081,.086,.139);
    env=mix(env,plate,clear*noon*(.16+.35*(1.-ndv))*smoothstep(-.85,.16,r.y));
    float line=1.-smoothstep(.016,.081,abs(r.y+.089-.062*sin(r.x*9.+uMeters*.021)));
    float overhead=pow(sat(r.y),3.)*pow(.5+.5*cos(r.x*14.+r.z*4.+uMeters*.494),11.);
    env+=(vec3(.57,.91,1.35)*line*(.61+uTunnel*1.53)+vec3(.412,.822,1.14)*overhead*(.99+uTunnel*3.08))*clear;
  }
  if(uWheel<.5&&rough>.39&&metallic>.39&&metallic<.55){
    vec2 texel=(local.xz+local.y*vec2(.22,.82))*197.;
    vec2 slope=fwidth(texel);
    vec2 threads=cos(vec2(texel.x+texel.y,texel.x-texel.y)*6.283);
    float weave=threads.x*threads.y*(1.-smoothstep(.17,.91,max(slope.x,slope.y)));
    env*=.92+.15*weave;
    color*=1.+.13*weave;
  }
  color+=F*env*(1.-.89*rough);
  float peak=pow(sat(dot(r,uSun)),mix(290.,10.,rough));
  peak*=pow(1.-rough*.88,2.);
  color+=peak*(vec3(3.1,1.52,.56)*(.192+F))*(1.-uTunnel)*(1.-uNight);
  color+=pow(1.-ndv,3.)*vec3(1.,.437,.15)*(.97-rough)*sat(dot(n,uSun)+.42)*.78*(1.-uTunnel)*(1.-uNight);
  color*=ao*mix(.197,1.,aoBake);
  color+=base*emit*5.;
  gl_FragColor=vec4(air(color,P),0.);
}`;

export const QUAD_VERT = `
varying vec2 st;
void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}`;

export const BLOOM_FRAG = `
varying vec2 st;
uniform sampler2D tex;
uniform vec2 axis;
uniform float pre;
vec3 fetch(vec2 q){
  vec3 c=texture2D(tex,q).rgb;
  if(pre>.5)c=max(c-.79,vec3(0.));
  return min(c,vec3(7.));
}
void main(){
  vec3 c=fetch(st)*.227027;
  c+=.316216*(fetch(st+axis*1.384615)+fetch(st-axis*1.384615));
  c+=.07027*(fetch(st+axis*3.230769)+fetch(st-axis*3.230769));
  gl_FragColor=vec4(c,1.);
}`;

export const POST_FRAG = `
varying vec2 st;
uniform sampler2D tex,depthMap,glow;
uniform vec4 flow;
uniform mat4 transform;
uniform float reproject;
uniform float near,far,amount,grain,exposure;
uniform vec2 px;
uniform vec2 lens;
float rnd(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))));}
vec3 film(vec3 c){
  c*=exposure;
  vec3 a=c*(2.51*c+.03);
  vec3 b=c*(2.43*c+.59)+.14;
  c=clamp(a/b,0.,1.);
  return pow(c,vec3(.454545));
}
void main(){
  vec4 raw=texture2D(tex,st);
  float z=texture2D(depthMap,st).r;
  float w=near*far/(far-(far-near)*z);
  vec2 vel=(flow.xy-(st*2.-1.)*flow.w)*.5/max(.1,w+flow.w);
  if(reproject>.5){
    vec4 prev=transform*vec4(st*2.-1.,z*2.-1.,1.);
    vel=prev.xy*.5/max(.0001,prev.w)+.5-st;
  }
  vel*=min(1.,.109/max(.0001,length(vel)))*raw.a*amount;
  vec3 c=raw.rgb;
  if(dot(vel,vel)>.00000071){
    float noise=rnd(gl_FragCoord.xy);
    float total=1.;
    for(int i=0;i<BLUR_TAPS;i++){
      float t=(float(i)+noise)/float(BLUR_TAPS)-.5;
      vec4 q=texture2D(tex,st+vel*t);
      float f=q.a*(1.-abs(t));
      c+=q.rgb*f;total+=f;
    }
    c/=total;
  }
  #ifdef CINEMA
  // Integrate a thin-lens aperture on distant scenery. The G-buffer mask
  // keeps the lead car in focus, even through the suspension gaps.
  float blur=lens.y*smoothstep(lens.x,lens.x*3.8,w)*raw.a;
  if(blur>.00022){
    vec3 sum=c;float count=1.;
    float phase=rnd(gl_FragCoord.xy)*6.283185;
    for(int j=0;j<24;j++){
      float th=float(j)*2.39996+phase;
      float t=(float(j)+.5)/24.;
      vec2 rot=vec2(cos(th),sin(th))*sqrt(t)*vec2(px.x/px.y,1.);
      vec2 uv=st+rot*blur+vel*(t-.5);
      vec4 q=texture2D(tex,uv);
      sum+=q.rgb*q.a;
      count+=q.a;
    }
    c=mix(c,sum/count,.91);
  }
  #endif
  vec3 light=texture2D(glow,st).rgb;
  c+=light*.245;
  #ifdef CINEMA
    vec3 stretch=vec3(0.);
    for(int i=1;i<=7;i++){
      vec2 off=vec2(float(i)*.0041,0.);
      stretch+=texture2D(glow,st+off).rgb+texture2D(glow,st-off).rgb;
    }
    c+=stretch*.0055;
  #endif
  vec2 q=st-.5;
  c*=1.04-.81*dot(q,q);
  c=film(max(vec3(.00002),c));
  c=(c-.5)*1.045+.5;
  c+=vec3(.012,.013,.023);
  c+=vec3(.0,.011,.025)*max(0.,.5-c.r);
  c+=grain*(rnd(gl_FragCoord.xy*1.47)-.5);
  gl_FragColor=vec4(c,1.);
}`;
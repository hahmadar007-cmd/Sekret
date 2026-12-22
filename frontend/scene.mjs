// SEKRET • geometry in original reference coordinates. Time in seconds.
export const duration=5.6;
const plane="M400 179 635 259 630 283 457 224 535 347 571 332 610 379 602 345 497 255 631 289 634 314 592 304 624 332 645 448 565 361 526 377Z";
const letters=[
'M309.5 519.5H292Q290 508 281 508.5Q272 509 272 516Q272 522 283 525L293 528Q312 533 311 550Q310 573 282 573Q253 573 251 549H268.5Q271 560 283 560Q293 560 293 552Q293 546 282 543L271 540Q253 535 254 519Q254 496 281 495.7Q307 495 309.5 519.5Z',
'M324 497H378.5V510.8H341.6V527.6H376.2V541.2H341.6V557.8H379.6V571.5H324Z',
'M393.3 497H410.8V530.4L440.5 497H461L429.3 532.4L459.8 571.5H438L417 543L410.8 549.5V571.5H393.3Z',
'M471.7 497H505Q531 497 531 517.5Q531 531 517 535.5Q525 537 527 548L530 563Q531 568 534 571.5H514Q512 568 511 559L509.5 552Q508 542.5 498 542.5H489.2V571.5H471.7ZM489.2 510.7V529.6H501Q513 529.6 513 520Q513 510.7 501 510.7Z',
'M545.4 497H599.8V510.8H563V527.6H597.5V541.2H563V557.8H601V571.5H545.4Z',
'M607.7 497H674.2V510.9H649.7V571.5H632.2V510.9H607.7Z'];
const pi=Math.PI,sin=Math.sin,cos=Math.cos,clamp=x=>Math.min(1,Math.max(0,x)),smooth=x=>clamp(x)**2*(3-2*clamp(x));
const a0=.752,a1=2*pi+.3585,R=173.6,xy=a=>[460+R*cos(a),249+R*sin(a)];
const arc='M'+xy(a0)+' A173.6 173.6 0 1 1 '+xy(a1);
const grad=(id,a,b,attr='')=>`<linearGradient id="${id}" x2="0" y2="1" ${attr}><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
const word=letters.map((d,i)=>`<path id="glyph${i}" fill-rule="evenodd" d="${d}"/>`).join('');
const def=grad('ink','#21D8D5','#538EEA','gradientUnits="userSpaceOnUse" y1="496"').replace('y2="1"','y2="573"');
const ring=`<path id="ring" d="${arc}" fill="none" stroke="#00AEEF" stroke-width="24.3"/>`;
const craft=`<path id="plane" d="${plane}" fill="#00AEEF"/>`;
export const logo=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="237 49 451 539" width="902" height="1078" role="img" aria-label="SEKRET"><defs>${def}</defs>${ring}${craft}<g id="wordmark" fill="url(#ink)">${word}</g></svg>`;
// Cubic flight segments matched to the circular tangent at both joins.
function bez(t,start,end,...p){
 const u=clamp((t-start)/(end-start)),v=1-u;
 return [0,1].map(i=>v**3*p[0][i]+3*v*v*u*p[1][i]+3*v*u*u*p[2][i]+u**3*p[3][i]);
}
function pos(t){
 if(t<.52)return bez(t,0,.52,[-590,389],[-280,420],[10,114],[360,138]);
 if(t<1)return bez(t,.52,1,[360,138],[581,153],[715,229],xy(a0));
 if(t<2.5)return xy(a0+(a1-a0)*(t-1)/1.5);
 if(t<3.12)return bez(t,2.5,3.12,xy(a1),[568,468],[64,411],[226,524]);
 if(t<3.94)return bez(t,3.12,3.94,[226,524],[319,589],[564,496],[713,536]);
 if(t<4.43)return bez(t,3.94,4.43,[713,536],[884,582],[807,272],[664,265]);
 if(t<4.68)return bez(t,4.43,4.68,[664,265],[600,262],[592,378],[554,336]);
 return bez(t,4.68,5,[554,336],[540,321],[535,316],[535,316]);
}
const keys=[[0,.59],[.46,.45],[1,.34],[1.8,.31],[2.5,.34],[2.94,.28],[3.55,.26],[3.94,.32],[4.36,.42],[4.67,.56],[5,1]];
function size(t){for(let i=1;i<keys.length;i++){const [b,y]=keys[i],[a,x]=keys[i-1];if(t<=b)return x+(y-x)*smooth((t-a)/(b-a))}return 1}
const bubbles=[ // x y width scale fill message angle
[.188,.25,196,1.2,0,'Hey!',-7],[.81,.205,293,1.04,1,'Study group?',6],
[.084,.53,189,.93,2,'wave',5],[.86,.55,264,1.15,0,'On my way',-5],
[.20,.79,356,1,1,'See you tomorrow!',4],[.776,.81,311,.9,3,'Sent privately',5],
[.32,.115,140,.72,3,'dots',6],[.688,.363,122,.74,2,'heart',-9],
[.304,.571,139,.65,3,'dots',-5],[.94,.10,226,.65,3,'wave',-8],
[.07,.94,148,.85,2,'heart',-9],[.638,.962,168,.62,1,'dots',3],
[.046,.066,185,.7,1,'wave',7],[.97,.90,157,.84,3,'dots',-9]];
function bubble([x,y,w,k,c,msg,rot],i){
 let fg=['#253D2C','#E1FFEB','#F0FFFF','#CFFFDC'][c];
 const content=msg==='dots'?[0,1,2].map(j=>`<circle cx="${(j-1)*26}" r="8" fill="${fg}"/>`).join(''):msg==='heart'?`<path fill="${fg}" d="M0 24C-63 -11 -19 -43 0 -21C19 -43 63 -11 0 24"/>`:msg==='wave'?[9,18,32,19,42,56,27,14,36,24,16,8].map((h,j)=>`<rect x="${j*11-64}" y="${-h/2}" width="6" height="${h}" rx="3" fill="${fg}"/>`).join(''):`<text text-anchor="middle" x="${c===0?-15:0}" y="11" font-family="Arial, sans-serif" font-size="33" font-weight="600" fill="${fg}">${msg}</text>${c===0?`<path transform="translate(${w/2-50} 3)" d="M0 0l7 7 15-16M11 3l4 4 15-16" stroke="#2E6F40" stroke-width="3.4" stroke-linecap="round" fill="none"/>`:''}`;
 const r=w/2;
 return `<g id="b${i}"><g transform="rotate(${rot}) scale(${k})"><path transform="scale(${c===0||c===2?-1:1} 1)" d="M${-r} -9Q${-r} -47 ${-r+39} -47H${r-39}Q${r} -47 ${r} -9V9Q${r} 47 ${r-39} 47H${-r+44}Q${-r+14} 61 ${-r-4} 54Q${-r+12} 47 ${-r+12} 36Q${-r} 25 ${-r} 7Z" fill="url(#chat${c})" stroke="#CFFFDC" stroke-opacity=".27" stroke-width="1.6"/>${content}</g></g>`;
}
export function mount(el){
 el.innerHTML=`<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" style="display:block;background:#253D2C" role="img" aria-label="SEKRET"><defs>${def}
 <radialGradient id="forest" cx="49%" cy="44%" r="73%"><stop stop-color="#214C39"/><stop offset=".44" stop-color="#20543B"/><stop offset=".79" stop-color="#253D2C"/><stop offset="1" stop-color="#102B23"/></radialGradient>
 <radialGradient id="light"><stop stop-color="#68BA7F" stop-opacity=".33"/><stop offset="1" stop-color="#2E6F40" stop-opacity="0"/></radialGradient>
 ${grad('chat0','#CFFFDC','#9CECB5')+grad('chat1','#68BA7F','#2E6F40')+grad('chat2','#35D5D7','#3887D3')+grad('chat3','#398970','#265D52')}
 <filter id="far" x="-35%" y="-70%" width="170%" height="240%"><feGaussianBlur stdDeviation="4"/></filter>
 <filter id="soft" x="-35%" y="-70%" width="170%" height="240%"><feGaussianBlur stdDeviation="1.7"/></filter>
 </defs><rect width="100%" height="100%" fill="url(#forest)"/><ellipse cx="12%" cy="8%" rx="54%" ry="64%" fill="url(#light)"/><ellipse cx="96%" cy="82%" rx="45%" ry="55%" fill="url(#light)" opacity=".72"/>
 ${bubbles.map(bubble).join('')}<g id="brand">${ring}<g fill="url(#ink)">${word}</g><g id="flight">${craft}</g></g></svg>`;
 const svg=el.firstElementChild,get=id=>svg.querySelector('#'+id),attr=(e,k,v)=>e.setAttribute(k,v);
 const B=bubbles.map((_,i)=>get('b'+i)),G=letters.map((_,i)=>get('glyph'+i)),F=get('flight'),A=get('ring'),L=A.getTotalLength();
 attr(A,'stroke-dasharray',L+' '+(L+5));
 let W,H,S;
 function resize(){
 const ratio=el.clientWidth/Math.max(1,el.clientHeight);
 H=ratio<1?1080/ratio:1080;W=H*ratio;S=Math.min(1.09,Math.max(.8,W/1400),H/900);if(ratio<1)S=1.31;
 attr(svg,'viewBox',`0 0 ${W} ${H}`);
 }
 resize();
 function seek(t){
 const end=smooth((t-4.1)/.92),p=pos(t),u=pos(t-.003),v=pos(t+.003);
 const angle=t>=4.98?0:(Math.atan2(v[1]-u[1],v[0]-u[0])*180/pi+134.58)*(1-smooth((t-4.68)/.27));
 const settle=1+.014*Math.sin(pi*smooth((t-4.65)/.45));
 attr(get('brand'),'transform',`translate(${W/2} ${H/2}) scale(${S*settle}) translate(-462 -318)`);
 attr(A,'stroke-dashoffset',L*(1-clamp((t-1)/1.5)));
 const shine=1-smooth((t-4.56)/.42);
 attr(get('plane'),'fill','rgb('+Math.round(68*shine)+','+Math.round(174+59*shine)+','+Math.round(239+16*shine)+')');
 const s=size(t),bank=1-(.14+.10*sin(t*8))*(1-smooth((t-4.56)/.43));
 attr(F,'transform',`translate(${p}) rotate(${angle-134.58}) scale(${s} ${s*bank}) rotate(134.58) translate(-535 -316)`);
 G.forEach((e,i)=>{let z=smooth((t-[3.166,3.315,3.45,3.57,3.69,3.81][i])/.158);attr(e,'opacity',z);attr(e,'transform','translate(0 '+(1-z)*11+')')});
 const clock=t<4?t:4+.52*(1-Math.exp(-(t-4)/.52));
 B.forEach((e,i)=>{
 const [x,y,w,k]=bubbles[i],n=smooth((t-.045*(i%6)+.16)/(.85+.06*(i%4))),small=W/H<1.24;
 let X=x*W,Y=y*H,K=Math.min(W/1740,1.12);
 if(small){
 const layout=[[.21,.17],[.75,.126],[.1,.34],[.78,.79],[.29,.883],[.71,.925],[.41,.058],[.9,.39],[.12,.66],[.96,.04],[.08,.965],[.32,.747],[.035,.071],[.943,.645]];
 X=layout[i][0]*W;Y=layout[i][1]*H;K=Math.min(W/1250,H/2050);
 if(H<1620&&[2,7,8,11,13].includes(i))K=0;
 }
 const d=(1-n)**2;
 X+=(sin(clock*1.02+i*2.7)*24*k+((x<.5?-1:1)*d*290))*K;
 Y+=(cos(clock*1.42+i*2.1)*22*k+(y-.5)*d*410)*K;
 attr(e,'transform',`translate(${X} ${Y}) scale(${K*(.84+.16*n)})`);
 attr(e,'opacity',(.16+.84*n)*(i<6?.94:.54)*(1-end*(i<6?.46:.57)));
 attr(e,'filter',i>=6||i===2?'url(#far)':end>.87?'url(#soft)':'none');
 });
 }
 return {seek,resize};
}

/* Read the official player locally. A nameplate is a visual observation, not a speaker label. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CouncilLiveNameplates = {observe:api.observe};
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const CDN = 'https://cdn.jsdelivr.net/npm/';
  const TESSERACT = CDN + 'tesseract.js@6.0.1/dist/';
  const INTEGRITY = 'sha384-r1ru3tcf6FhnCFR4B7pIFG+BhFF9LlFtz/P1y4pblWn3AGs9y3lBx5SKLNf4+rED';
  const SAMPLE_INTERVAL = 5200;
  const splitRegions = [
    [85/855,399/481,96/855,37/481,-8,130], [584/855,406/481,96/855,31/481,0,155],
    // Different committee cameras frame the desk and witness plates at different heights.
    [74/855,364/481,86/855,39/481,-8,130], [595/855,393/481,90/855,28/481,0,175],
    // Verified 2026-12-07 live split-screen framing: wide margin around all 3 syllables of the desk nameplate.
    [78/855,360/481,112/855,52/481,-8,135], [80/855,366/481,108/855,44/481,-8,145],
    // Mirrored left-table nameplates sit near the bottom-right of the left pane.
    [250/855,360/481,130/855,56/481,8,135], [240/855,365/481,135/855,52/481,0,145],
    [62/855,364/481,106/855,46/481,-8,155], [589/855,388/481,107/855,37/481,0,150],
    [578/855,404/481,106/855,34/481,0,175],
    [58/855,364/482,119/855,50/482], [622/855,387/482,119/855,50/482]
  ];
  const singleRegions = [
    // Budget committee, center desk (2895) and the angled desk in VOD 5633 at 03:48.
    [496/1280,662/720,214/1280,58/720,0,158], [281/1080,510/608,128/1080,54/608,-8,150],
    [0.075,0.680,0.245,0.222], [0.380,0.735,0.305,0.193],
    [106/1280,458/720,111/1280,58/720]
  ];
  const officeRoles = [
    '소통관','공보관','감사관','재난안전관','위원장','부위원장','의장','부의장','전문위원','사무국장',
    '실장','국장','과장','팀장','소장','본부장','단장','센터장','담당관','주무관','대표이사','부장','원장'
  ];
  const detailedOffice = /^(?:AI)?[가-힣]{1,15}(?:실장|국장|과장|팀장|부장|소장|본부장|단장|센터장|담당관|주무관|대표이사|원장)$/u;
  const councilLabel = '성남시의회|(?:의회운영|행정교육|경제환경|문화복지(?:체육)?|도시건설|예산결산특별|윤리특별)?위원회|부위원장|위원장|부의장|의장|(?:성남시|시)?의원|위원';
  const memberPrefix = new RegExp('^(?:'+councilLabel+')+','u');
  const memberSuffix = new RegExp('(?:'+councilLabel+')+$','u');
  const nodeNameCorrection = typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./name-correction.js') : null;
  let library;

  function loadLibrary() {
    if (!library) {
      library = new Promise((resolve,reject) => {
        const script = root.document.createElement('script');
        script.src=TESSERACT+'tesseract.min.js';
        script.integrity=INTEGRITY;
        script.crossOrigin='anonymous';
        const timer=root.setTimeout(()=>fail(),20000);
        function fail() {
          root.clearTimeout(timer);
          script.remove();
          reject(new Error('명패 인식 모듈을 불러오지 못했습니다.'));
        }
        script.onload=()=>{
          root.clearTimeout(timer);
          if (typeof root.Tesseract?.createWorker==='function') resolve(root.Tesseract);
          else fail();
        };
        script.onerror=fail;
        root.document.head.append(script);
      }).catch(error => { library=null; throw error; });
    }
    return library;
  }

  function hangul(value) {
    return typeof value==='string' ? value.normalize('NFKC').replace(/[^가-힣]/gu,'') : '';
  }
  function officeLabel(value) {
    return typeof value==='string' ? value.normalize('NFKC').replace(/[^가-힣A-Za-z]/gu,'')
      .replace(/^(?:ai|에이아이)(?=[가-힣])/iu,'AI') : '';
  }
  function plateParts(line,plate,roster) {
    let prefix=memberPrefix.exec(plate)?.[0] || '';
    const suffix=memberSuffix.exec(plate.slice(prefix.length))?.[0] || '';
    const end=plate.length-suffix.length;
    // Preserve the visible boundary in '위원 장 … …'. Without the space
    // or with a full name following the title, keep the chair designation.
    if (end-prefix.length===2 && prefix.endsWith('위원장') && !prefix.endsWith('부위원장')) {
      const source=line.normalize('NFKC');
      const boundary=/위\s*원\s+(?=장)/u.exec(source);
      if (boundary && hangul(source.slice(0,boundary.index+boundary[0].length))===prefix.slice(0,-1)) {
        if (roster.includes(plate.slice(prefix.length,end))) return null;
        prefix=prefix.slice(0,-1);
      }
    }
    const titles=[...new Set((prefix+suffix).match(/부위원장|위원장|부의장|의장/gu))];
    return titles.length>1 ? null : {name:plate.slice(prefix.length,end),presiding:titles[0]};
  }
  function hasOneVowelChange(heard, name) {
    if (heard.length!==name.length) return false;
    let changes=0;
    for (let i=0;i<heard.length;i++) {
      if (heard[i]===name[i]) continue;
      const a=heard.charCodeAt(i)-0xac00, b=name.charCodeAt(i)-0xac00;
      // The observed plate errors change one medial vowel and keep the onset and coda.
      if (Math.floor(a/588)!==Math.floor(b/588) || a%28!==b%28 || ++changes>1) return false;
    }
    return changes===1;
  }
  // At the lower image edge only the onset and vowel can remain above
  // the crop. Never replace a visible final consonant or guess a surname.
  function croppedPrefix(text,roster,staff) {
    const pair=String(text||'').normalize('NFC').replace(/\s/gu,'');
    if (!/^[가-힣]{2}$/u.test(pair)) return '';
    const fits=name=>name.length>=2 && [...pair].every((letter,i)=>{
      const code=letter.charCodeAt(0)-0xac00;
      return letter===name[i] || (code%28===0 && code===Math.floor((name.charCodeAt(i)-0xac00)/28)*28);
    });
    const candidates=roster.filter(fits);
    if (candidates.length!==1 || candidates[0].length!==3 || officeRoles.some(fits) || [...staff].some(fits)) return '';
    return candidates[0];
  }
  function observation(meeting, readings, divided, capturedAt) {
    const roster=(meeting.members || []).filter(name=>/^[가-힣]{2,4}$/u.test(name));
    const members=new Set(roster.filter((name,index)=>roster.indexOf(name)===index && roster.lastIndexOf(name)===index));
    const staffNames=new Set((meeting.staffRoster || []).map(row=>hangul(row?.name)));
    const permittedRoles=new Set([...officeRoles,...(meeting.staffRoster || [])
      .map(row=>officeLabel(row?.role)).filter(role=>role.length>=2 && role.length<=18)]);
    const names=new Map(), roles=new Set(), fragments=new Map();
    const matchPlate=root.CouncilNameCorrection?.matchPlate || nodeNameCorrection?.matchPlate;
    const excludeNames=[...staffNames];
    let ambiguousLine=false;
    for (const {text,confidence,regionKey,sign,clippedPrefix} of readings) {
      if (!Number.isFinite(confidence) || confidence<35) continue;
      if (clippedPrefix) {
        if (!divided || !regionKey || confidence<78 || !Number.isInteger(sign) || sign<0) continue;
        const match=croppedPrefix(text,roster,staffNames);
        if (!match) continue;
        const key='prefix/'+sign+'/'+match;
        if (!fragments.has(key)) fragments.set(key,new Set());
        fragments.get(key).add(regionKey);
        if (fragments.get(key).size>=2) names.set(match,confidence);
        continue;
      }
      for (const line of String(text || '').split(/\n/u)) {
        const plate=hangul(line);
        if (!plate) continue;
        // Strip only known council labels, so a name inside a sentence cannot become a match.
        const parts=members.has(plate) ? {name:plate} : plateParts(line,plate,roster);
        if (!parts) { ambiguousLine=true; continue; }
        const {name,presiding}=parts;
        if (presiding && (!name || name.length===2 || members.has(name))) roles.add(presiding);
        if (members.has(name) && !staffNames.has(name)) {
          names.set(name,Math.max(confidence,names.get(name) || 0));
          continue;
        }
        const office=officeLabel(line);
        if (!presiding && (permittedRoles.has(office) || (confidence>=78 && detailedOffice.test(office)))) {
          roles.add(office);
          continue;
        }
        if (roster.filter(member=>plate.includes(member)).length>1) {
          ambiguousLine=true;
          continue;
        }
        if (confidence<50 || name.length<2 || name.length>4 || staffNames.has(name) || typeof matchPlate!=='function') continue;
        // A detected desk sign can lose a final consonant or even a character.
        // Static fallback rectangles also cover papers and the audience, so
        // keep those matches to the existing single-vowel rule.
        const partial=!presiding && !!regionKey && name.length===2 && confidence>=68;
        const match=matchPlate(name,roster,{excludeNames,allowPartial:partial});
        if (!members.has(match) || staffNames.has(match)) continue;
        if (partial && match.length===3) {
          const key=String(sign)+'/'+match;
          if (!fragments.has(key)) fragments.set(key,new Set());
          fragments.get(key).add(regionKey);
          if (fragments.get(key).size<2) continue;
        } else if (!regionKey && !hasOneVowelChange(name,match)) continue;
        names.set(match,Math.max(confidence,names.get(match) || 0));
        if (presiding) roles.add(presiding);
      }
    }
    const matchedMembers=ambiguousLine ? [] : [...names.keys()];
    const split=!!divided;
    const usable=!split && !ambiguousLine && !roles.size && matchedMembers.length===1 && names.get(matchedMembers[0])>=68;
    return {capturedAt,matchedMembers,roles:[...roles],split,usable};
  }

  function splitBorder(context,width,height) {
    return !!splitLayout(context,width,height);
  }
  function splitLayout(context,width,height) {
    const middle=Math.round(width/2), top=Math.round(height*0.13), length=Math.round(height*0.64);
    const pixels=context.getImageData(middle-5,top,11,length).data;
    for (let x=3;x<=7;x++) {
      let hits=0;
      for (let y=0;y<length;y+=3) {
        const idx=(y*11+x)*4, left=idx-12, right=idx+12;
        const white=pixels[idx]>=218 && pixels[idx+1]>=218 && pixels[idx+2]>=218;
        if (white && pixels[idx]>Math.min(pixels[left],pixels[right])+25) hits++;
      }
      if (hits>=Math.ceil(length/3)*0.76) return 'center';
    }
    // A framed broadcast puts the close desk on either side. The narrow
    // seam is cyan or dark blue depending on the underlying title graphic.
    if (width<320 || height<180) return '';
    const y0=Math.round(height*.17), n=Math.round(height*.60);
    const ratio=(fraction,test)=>{
      const strip=context.getImageData(Math.round(width*fraction),y0,1,n).data;
      let count=0;
      for (let i=0;i<n*4;i+=12) if (test(strip[i],strip[i+1],strip[i+2])) count++;
      return count/Math.ceil(n/3);
    };
    const cyan=(r,g,b)=>g>125 && g>r+80 && b>r+100 && b>=g-8;
    const blue=(r,g,b)=>b>r+45 && b>g+14;
    if (ratio(.02,blue)<.75 || ratio(.98,blue)<.75) return '';
    const colored=(r,g,b)=>blue(r,g,b)||cyan(r,g,b);
    for (const [side,center] of [['left',.346],['right',.654]]) {
      const line=[-.003,0,.003].filter(off=>ratio(center+off,colored)>=.70);
      if (line.length>=2 && ratio(center-.018,colored)<.30 && ratio(center+.018,colored)<.30) return side;
    }
    return '';
  }

  // Find light lettering surrounded by a dark desk sign. Only the lower part
  // of an official council frame is considered. The result is a crop, not an identity.
  function detectPlates(pixels,width,height,layout='') {
    if (width<320 || height<180 || pixels?.length!==width*height*4) return [];
    const step=Math.max(2,Math.round(height/210));
    const top=Math.floor(height*.59), cols=Math.floor(width/step), rows=Math.floor((height-top)/step);
    const stride=cols+1, sat=new Uint32Array(stride*(rows+1));
    const white=new Uint8Array(cols*rows);
    for(let y=0;y<rows;y++) {
      let dark=0;
      for(let x=0;x<cols;x++) {
        let count=0;
        for(let py=0;py<step;py++) {
          let pos=((top+y*step+py)*width+x*step)*4;
          for(let px=0;px<step;px++,pos+=4) {
            const r=pixels[pos],g=pixels[pos+1],b=pixels[pos+2];
            if(r<110 && g<110 && b<124) dark++;
            else if(r>148 && g>148 && b>138 && Math.max(r,g,b)-Math.min(r,g,b)<70) count++;
          }
        }
        sat[(y+1)*stride+x+1]=sat[y*stride+x+1]+dark;
        white[y*cols+x]=count;
      }
    }
    function backing(x,y,rx,ry) {
      const l=Math.max(0,x-rx),r=Math.min(cols,x+rx+1),t=Math.max(0,y-ry),b=Math.min(rows,y+ry+1);
      return (sat[b*stride+r]-sat[t*stride+r]-sat[b*stride+l]+sat[t*stride+l])/((r-l)*(b-t)*step*step);
    }
    const unit=height/step;
    // Remove bright paperwork and monitor panels before searching for letters.
    const seen=new Uint8Array(white.length);
    for(let i=0;i<white.length;i++) {
      if (!white[i] || seen[i]) continue;
      const q=[i];seen[i]=1;
      let l=cols,r=0,t=rows,b=0,area=0;
      for(let n=0;n<q.length;n++){
        const k=q[n],x=k%cols,y=Math.floor(k/cols);
        l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
        area+=white[k];
        for(let a=Math.max(0,y-1);a<=Math.min(rows-1,y+1);a++)
          for(let c=Math.max(0,x-1);c<=Math.min(cols-1,x+1);c++){
            const j=a*cols+c;
            if(white[j] && !seen[j]) {seen[j]=1;q.push(j);}
          }
      }
      if(r-l>unit*.118 || b-t>unit*.102 || area>height*height*.003 || area<step*1.5) {
        for(const k of q) white[k]=0;
      }
    }
    const rx=Math.round(unit*.029), ry=Math.round(unit*.022);
    for(let y=0;y<rows;y++) for(let x=0;x<cols;x++) {
      const k=y*cols+x;
      if (white[k] && (white[k]<step*.55 || backing(x,y,rx,ry)<.60)) white[k]=0;
    }
    const out=[];
    // Two-syllable office signs leave a wide space between their glyphs.
    // Only group across this distance on the same dark baseline.
    const dx=Math.round(unit*.096),dy=Math.round(unit*.019);
    for(let i=0;i<white.length;i++) {
      if(!white[i]) continue;
      const q=[i]; white[i]=0;
      let left=cols, right=0, start=rows, end=0;
      for(let n=0;n<q.length;n++) {
        const k=q[n],x=k%cols,y=Math.floor(k/cols);
        left=Math.min(left,x);right=Math.max(right,x);start=Math.min(start,y);end=Math.max(end,y);
        for(let a=Math.max(0,y-dy);a<=Math.min(rows-1,y+dy);a++)
          for(let b=Math.max(0,x-dx);b<=Math.min(cols-1,x+dx);b++) {
            const j=a*cols+b;
            if(white[j]) {white[j]=0;q.push(j);}
          }
      }
      const w=right-left+1,h=end-start+1,fill=q.length/(w*h);
      // The close pane in a framed broadcast is about 2/3 of a normal
      // split view. Do not lower the size threshold on the audience side.
      const reduced=(layout==='right' ? left/cols>.654 : layout==='left' && right/cols<.346) &&
        (top+start*step)/height>.63 && (top+end*step)/height<.82;
      if(w<unit*(reduced ? .078 : .115) || w>unit*.61 || h<unit*(reduced ? .019 : .025) || h>unit*.124 ||
         w/h<(reduced?1.55:1.9) || w/h>9 || fill<.07 || fill>.62 || q.length<(reduced?13:22)) continue;
      const cx=Math.round((left+right)/2), cy=Math.round((start+end)/2);
      const backingRatio=backing(cx,cy,Math.ceil(w/2),Math.ceil(h/2));
      if(backingRatio<.53) continue;
      let xx=0,xy=0;
      for(const k of q) {
        const x=k%cols-(left+right)/2;
        xx+=x*x;xy+=x*(Math.floor(k/cols)-(start+end)/2);
      }
      const angle=-Math.round(Math.atan(xy/xx)*180/Math.PI);
      if(Math.abs(angle)>16) continue;
      const x=Math.max(0,(left-2)*step), y=Math.max(0,top+(start-1)*step);
      const box=[x/width,y/height,Math.min(width-x,(w+4)*step)/width,Math.min(height-y,(h+2)*step)/height,angle,150];
      out.push({box,score:q.length*backingRatio*(1+cy/rows)});
    }
    return out.sort((a,b)=>b.score-a.score).slice(0,3).map(o=>o.box);
  }

  function plateRegions(boxes,divided) {
    const crops=[];
    const add=(x,y,w,h,a,t,stretch=1)=>{
      const l=Math.max(0,x),top=Math.max(0,y);
      const width=Math.min(1,x+w)-l,height=Math.min(1,y+h)-top;
      if(width>0 && height>0) crops.push([l,top,width,height,a,t,stretch]);
    };
    for(const [x,y,w,h,a,t] of boxes) {
      add(x,y,w,h,a,t);
      if(divided && w>.175 && w/h>1.9) {
        // An office prefix is in smaller lettering beside the member name.
        add(x+w*.01,y+h*.25,w*.365,h*.80,a,145);
        add(x+w*.39,y-h*.12,w*.65,h*1.12,a,200);
      } else if(!divided && y+h>.97) {
        // At a cropped bottom edge, separate thin lettering from the desk.
        add(x-w*.115,y-h*.09,w*1.25,h*1.2,0,215);
      }
    }
    return crops.slice(0,8);
  }

  // Examine every sign once before retrying an uncertain reading. Keep the
  // previous ceiling of 9 (single) or 13 (split) recognitions per frame.
  async function readPlates(meeting,boxes,divided,capturedAt,recognize,layout='') {
    const framed=divided && (layout==='left' || layout==='right');
    if (framed) {
      // The lower blue band contains a civic slogan, never a desk sign.
      const divider=layout==='left' ? .346 : .654;
      boxes=boxes.filter(([x,y,w])=>y<.81 && !(x<divider && x+w>divider));
    }
    const fallback=divided ? splitRegions : [...singleRegions,...splitRegions.slice(0,4)];
    const readings=[], pending=[];
    const titleSeats=new Set();
    let sign;
    const read=async (region,detected=true)=>{
      if (readings.length>=fallback.length) return false;
      const result=await recognize(region);
      if (!result) return false;
      readings.push(detected ? {...result,regionKey:region.join(','),sign,clippedPrefix:detected==='prefix'} : result);
      return true;
    };
    const current=()=>{
      const row=observation(meeting,readings,divided,capturedAt);
      if (!divided && boxes.length>1) row.usable=false;
      // The overview includes two seats. Seeing one title alone must not
      // make that person the default respondent for the whole exchange.
      if (framed && titleSeats.size<2 && row.roles.length===1) row.roles=[];
      return row;
    };
    const complete=()=>{
      const all=current();
      if (!divided) return boxes.length===1 && all.usable;
      if (all.matchedMembers.length!==1 || !all.roles.length) return false;
      const strong=observation(meeting,readings.filter(r=>r.confidence>=68),true,capturedAt);
      return strong.matchedMembers[0]===all.matchedMembers[0];
    };
    for(const box of boxes) {
      sign=boxes.indexOf(box);
      const offset=readings.length;
      for (const region of plateRegions([box],divided)) {
        if (!await read(region)) return current();
      }
      const [x,y,w,h,a]=box;
      if (divided && x>.5 && w>.175 && w/h>1.9) {
        // On the reverse shot, the curved plaque runs away from the lens.
        const seen=observation(meeting,readings.slice(offset),true,capturedAt);
        if ((!seen.roles.length || !seen.matchedMembers.length) && y+h>w*.403) {
          if (!seen.roles.length && !await read([x+w*.005,y+h-w*.332,w*.356,w*.324,a,90,.85])) return current();
          if (!seen.matchedMembers.length) {
            const nameArea=[x+w*.382,y+h-w*.403,Math.min(1-x-w*.382,w*.64),w*.403,a+1];
            if (!await read([...nameArea,120,.82])) return current();
            if (!observation(meeting,readings.slice(offset).filter(r=>r.confidence>=68),true,capturedAt).matchedMembers.length &&
                !await read([...nameArea,110,.81])) return current();
          }
        }
      }
      if (framed && w<.085 && y>.63 && h>.022 && ((layout==='right' && x>.654) || (layout==='left' && x+w<.346)) &&
          !observation(meeting,readings.slice(offset),true,capturedAt).matchedMembers.length) {
        // A small number of pixels carry the final consonants. Keep more
        // of the strokes and discard the bright area around the frame.
        if (!await read([x+w*.02,y+h*.02,w*.96,h*.96,a,110])) return current();
      }
      const seen=observation(meeting,readings.slice(offset).filter(r=>r.confidence>=68),divided,capturedAt);
      if (!seen.matchedMembers.length && !seen.roles.length) pending.push(box);
    }
    if (framed) {
      const left=layout==='left';
      const close=boxes.filter(([x,y,w,h])=>(left ? x+w<.35 : x>.65) &&
        y>.63 && h>.025 && w>h*1.55 && w<h*3.8);
      for (const box of close) {
        if (!pending.includes(box)) continue;
        // A reflective cup can extend a connected component on the outer
        // edge. Anchor the tight crop on the unobscured side of the sign.
        const [x,y,w,h]=box;
        sign=boxes.indexOf(box);
        const l=left ? x+w-h*1.78 : x-h*.14;
        if (!await read([l,y,h*1.92,h*.96,left ? 5 : -5,130])) return current();
        const known=observation(meeting,readings.filter(r=>r.confidence>=68),true,capturedAt);
        if (!known.matchedMembers.length &&
            !await read([l-h*.16,y-h*.08,h*2.25,h*1.02,left ? 8 : -8,105])) return current();
      }
      // Only try the two title strips in the wide pane of the branded
      // layout. Text in an office crop cannot contribute a member identity.
      const titles=left ? [[.619,.593,.049,.038,0,105],[.8075,.596,.039,.031,-3,110]] :
        [[.150,.593,.049,.038,0,105],[.3385,.596,.039,.031,-3,110]];
      // Try each desk once before spending any spare calls on wider
      // margins and the lower contrast of the small overview nameplates.
      const offset=left ? 0 : .469;
      for (const [seat,area] of [[0,titles[0]],[1,titles[1]],
          [1,[.8075-offset,.593,.049,.038,-3,110]],
          [0,[.6165-offset,.590,.043,.047,-2,92]],
          [0,[.616-offset,.592,.050,.041,0,92]],
          [0,[.6165-offset,.590,.043,.047,0,92]]]) {
        if (titleSeats.has(seat)) continue;
        if (!await read(area,false)) return current();
        const index=readings.length-1, r=readings[index];
        if (r.confidence>=35 && officeRoles.includes(officeLabel(r.text))) titleSeats.add(seat);
        else readings[index]={text:'',confidence:0};
      }
      if (current().matchedMembers.length===1 && current().roles.length) return current();
    }
    if (divided && boxes.some(([x])=>x>.5) && !boxes.some(([x])=>x<.5)) {
      // Two widely spaced office characters need not form one connected region.
      if (!await read([307/1080,543/608,145/1080,45/608,0,145],false)) return current();
    }
    if (boxes.length && complete()) return current();
    if (divided) {
      // A cup or a paper edge immediately to the left of an angled sign can
      // form one connected component with its letters. Keep the right edge
      // and use glyph height to re-estimate a three-syllable reading area.
      // The original, wider reading stays in the set for conflict checks.
      const angled=pending.filter(([x,y,w,h,a])=>x+w<=.5 && y>=.70 && y+h<=.98 &&
        a>=1 && a<=12 && w>=h*1.6 && w<=h*3.2);
      for (const box of angled) {
        sign=boxes.indexOf(box);
        const [x,y,w,h]=box, width=h*1.55;
        if (!await read([x+w-width,y-h*.06,width+.003,h*1.12,8,185])) return current();
      }
      // A short, widely spaced two-letter office title may not form a box.
      if (angled.length && !boxes.some(([x])=>x>=.5) &&
          !await read([.79,.883,.156,.1,0,180],false)) return current();
      if (angled.length && complete()) return current();
    }
    // If the desk slopes down to the right, the last glyph can disappear
    // below the frame. Re-read the first two with independent crop margins.
    if (divided && !framed) for (const box of pending) {
      const [x,y,w,h,a]=box;
      if (y+h<.997 || a>-3 || a< -11 || w<h*1.75 || w>h*2.65 || w<.085 || x<w*.03 || x+w>.997) continue;
      sign=boxes.indexOf(box);
      if (!await read([x-w*.02,y-h*.08,w*.70,h*1.08,a-7,125],'prefix') ||
          !await read([x-w*.01,y-h*.04,w*.68,h*1.04,a-5,100],'prefix') || complete()) return current();
    }
    // When the bottom of an angled plaque is cropped by the feed, allow
    // space above the letters, keeping the lower strokes at the frame edge.
    for (const box of pending) {
      const [x,y,w,h,angle]=box;
      if (y+h<.99 || Math.abs(angle)>9 || w<h*1.45 || w>h*2.7) continue;
      sign=boxes.indexOf(box);
      const a=angle<0 ? -5 : 5;
      const top=y-.009;
      const narrow=[x,top,w,1-top,a,125];
      const wide=[Math.max(0,x-w*.06),top,w*1.12,1-top,a,105,.92];
      if (!await read(divided ? wide : narrow) || complete()) return current();
      if (!await read(divided ? narrow : [wide[0],top,wide[2],1-top,a,155]) || complete()) return current();
    }
    // Near the lower frame edge try a wider stroke mask. At ordinary desks,
    // isolate glare first, then allow for faint strokes and perspective.
    for (const round of [0,1,2]) {
      for (const box of pending) {
        sign=boxes.indexOf(box);
        const [x,y,w,h,angle]=box;
        const low=y+h>=.95;
        if (round===2 && !low) continue;
        const large=low && round===0;
        const zoom=large ? 1.18 : .96;
        const dim=round===(low ? 2 : 1);
        const left=Math.max(0,x+(1-zoom)*w/2), top=Math.max(0,y+(1-zoom)*h/2);
        if (!await read([left,top,Math.min(1-left,w*zoom),Math.min(1-top,h*zoom),
          angle+(dim?3:0),large?215:dim?125:225])) return current();
      }
      if (pending.length && complete()) return current();
    }
    for (const region of fallback) {
      if (framed && region[1]+region[3]>.82) continue;
      if (!await read(region,false)) break;
    }
    return current();
  }

  function cropFrame(canvas,region,crop,prepared) {
    const [x,y,w,h,angle=0,threshold,stretch=1]=region;
    const sw=Math.max(1,Math.round(w*canvas.width)), sh=Math.max(1,Math.round(h*canvas.height));
    const sx=Math.round(x*canvas.width),sy=Math.round(y*canvas.height);
    const scale=Math.min(4,440/sw);
    const ww=Math.round(sw*scale*stretch),hh=Math.round(sh*scale),padding=16;
    crop.width=ww+2*padding;
    crop.height=hh+2*padding;
    const context=crop.getContext('2d');
    context.fillStyle='#fff';
    context.fillRect(0,0,crop.width,crop.height);
    context.translate(crop.width/2,crop.height/2);
    context.rotate(angle*Math.PI/180);
    if (!threshold) {
      context.filter='grayscale(1) contrast(1.7)';
      context.drawImage(canvas,sx,sy,sw,sh,-ww/2,-hh/2,ww,hh);
      return;
    }
    // Threshold the glyphs before rotating. Post-rotation thresholding can erase thin strokes.
    prepared.width=ww;
    prepared.height=hh;
    const staging=prepared.getContext('2d',{willReadFrequently:true});
    staging.drawImage(canvas,sx,sy,sw,sh,0,0,ww,hh);
    const pixels=staging.getImageData(0,0,ww,hh);
    for (let i=0;i<pixels.data.length;i+=4) {
      const luminance=.299*pixels.data[i]+.587*pixels.data[i+1]+.114*pixels.data[i+2];
      pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=luminance>=threshold ? 0 : 255;
    }
    staging.putImageData(pixels,0,0);
    context.drawImage(prepared,-ww/2,-hh/2);
  }

  // A camera can change while OCR is still reading the previous desk.
  // Compare the two halves independently, so a switch on one side of a
  // split screen is visible even if the other side stays still.
  const PROBE_WIDTH=80, PROBE_HEIGHT=44, PROBE_MS=100;
  function sceneChanged(before,after) {
    if (before?.length!==PROBE_WIDTH*PROBE_HEIGHT*4 || after?.length!==before.length) return false;
    let moderate=0;
    for (const side of [0,40]) {
      let sum=0, changed=0, large=0, signed=0;
      const count=39*38;
      for (let y=3;y<42;y++) for(let x=1+side;x<39+side;x++) {
        const i=4*(y*PROBE_WIDTH+x);
        const r=after[i]-before[i], g=after[i+1]-before[i+1], b=after[i+2]-before[i+2];
        const delta=(Math.abs(r)+2*Math.abs(g)+Math.abs(b))/4;
        sum+=delta;
        signed+=(r+2*g+b)/4;
        if (delta>26) changed++;
        if (delta>65) large++;
      }
      // A uniform exposure change or small gesture should not reset the speaker.
      if (Math.abs(signed)>.9*sum && large<count*.4) continue;
      if (sum>count*17 && changed>count*.21 && large>count*.065) return true;
      if (sum>count*12 && changed>count*.16 && large>count*.04) moderate++;
    }
    return moderate===2;
  }

  function observe({video,meeting,onObservation=()=>{},onStatus=()=>{},onError=onStatus}) {
    if (!video || !meeting?.members?.length) return () => {};
    const canvas=root.document.createElement('canvas'), crop=root.document.createElement('canvas');
    const prepared=root.document.createElement('canvas');
    const context=canvas.getContext('2d',{willReadFrequently:true});
    let stopped=false, timer, worker, lastVideoTime, status;
    function report(message) {
      if (!stopped && status!==message) { status=message; onStatus(message); }
    }
    function stop() {
      if (stopped) return;
      stopped=true;
      root.clearTimeout(timer);
      root.clearTimeout(probeTimer);
      previousFrame=undefined;
      if (worker) void worker.terminate().catch(()=>{});
    }
    function fail(message) {
      if (stopped) return;
      stop();
      onError(message);
    }
    const probe=root.document.createElement('canvas');
    probe.width=PROBE_WIDTH; probe.height=PROBE_HEIGHT;
    const preview=probe.getContext('2d',{willReadFrequently:true});
    let probeTimer, previousFrame, previousTime, lastDecoded, scene=0, reading=false;
    let lastSampledScene=-1, cutAt=-1;
    const available=()=>!root.document.hidden || typeof video.getVideoPlaybackQuality==='function';
    function decodedCount() {
      try {
        const q=video.getVideoPlaybackQuality?.();
        const n=q?.totalVideoFrames-(q?.droppedVideoFrames||0);
        return Number.isFinite(n) && n>=0 ? n : undefined;
      } catch { return undefined; }
    }
    function next(delay=SAMPLE_INTERVAL) {
      if (stopped || !worker || reading) return;
      root.clearTimeout(timer);
      timer=root.setTimeout(()=>void sample(),delay);
    }
    function watchCamera() {
      if (stopped) return;
      try {
        const mediaTime=video.currentTime;
        if (!available() || video.paused || video.ended || video.seeking || video.readyState<2 ||
            !video.videoWidth || !video.videoHeight) {
          previousFrame=previousTime=undefined;
        } else if (mediaTime!==previousTime) {
          preview.drawImage(video,0,0,PROBE_WIDTH,PROBE_HEIGHT);
          const pixels=preview.getImageData(0,0,PROBE_WIDTH,PROBE_HEIGHT).data;
          const changed=sceneChanged(previousFrame,pixels);
          previousFrame=pixels; previousTime=mediaTime;
          if (changed) {
            ++scene;
            // Interrupt carry-over immediately. Never wait for recognition to finish.
            lastVideoTime=undefined;
            cutAt=Date.now();
            onObservation({capturedAt:new Date(cutAt).toISOString(),mediaTime,
              sceneCut:true,interrupted:true,usable:false,matchedMembers:[],roles:[],split:false});
            next(0);
          }
        }
      } catch (error) {
        fail(error?.name==='SecurityError' ? '이 영상은 브라우저에서 명패를 읽을 수 없습니다.' : '영상 명패 인식이 중단됐습니다.');
      }
      if (!stopped) probeTimer=root.setTimeout(watchCamera,PROBE_MS);
    }
    async function sample() {
      if (stopped) return;
      if (!available() || video.paused || video.ended || video.seeking || video.readyState<2 ||
          !video.videoWidth || !video.videoHeight || video.currentTime===lastVideoTime) {
        return next(scene!==lastSampledScene && !root.document.hidden ? PROBE_MS : SAMPLE_INTERVAL);
      }
      // Coarse browser clocks may stamp a zero-delay callback with the cut's
      // own time. Wait one frame so the new observation is strictly newer.
      if (Date.now()===cutAt) return next(16);
      // Audio can keep advancing while the browser stops decoding video.
      // Only a new picture can independently support a speaker.
      const count=decodedCount(), previous=lastDecoded;
      lastDecoded=count;
      if (root.document.hidden && !(count>previous)) return next();
      const epoch=scene, frameTime=video.currentTime;
      const startedAt=Date.now(), first=lastSampledScene!==epoch;
      lastSampledScene=epoch;
      let retry=false;
      reading=true;
      try {
        lastVideoTime=frameTime;
        canvas.width=Math.min(video.videoWidth,1080);
        canvas.height=Math.round(video.videoHeight*canvas.width/video.videoWidth);
        const capturedAt=new Date(startedAt).toISOString();
        context.drawImage(video,0,0,canvas.width,canvas.height);
        const layout=splitLayout(context,canvas.width,canvas.height),divided=!!layout;
        const boxes=detectPlates(context.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height,layout);
        const result=await readPlates(meeting,boxes,divided,capturedAt,async region=>{
          if (stopped || scene!==epoch || video.seeking || !available()) return null;
          cropFrame(canvas,region,crop,prepared);
          const {data}=await worker.recognize(crop);
          return {text:data?.text,confidence:data?.confidence};
        },layout);
        if (!stopped && scene===epoch && !video.seeking && available() && video.currentTime>=frameTime) {
          // A transition frame can be blurred. Give it one fresh picture, then
          // return to the regular cadence without competing with transcription.
          retry=first && !root.document.hidden && !result.matchedMembers.length && !result.roles.length;
          // OCR completes asynchronously, so expose the video time of the sampled frame.
          onObservation({...result,mediaTime:frameTime});
          report(result.matchedMembers.length || result.roles.length
            ? '영상 명패를 읽고 있습니다.' : '현재 화면에서 확인된 명패가 없습니다.');
        }
      } catch (error) {
        fail(error?.name==='SecurityError' ? '이 영상은 브라우저에서 명패를 읽을 수 없습니다.' : '영상 명패 인식이 중단됐습니다.');
      } finally {
        reading=false;
        const elapsed=Date.now()-startedAt;
        next(scene!==epoch ? 0 : retry ? Math.max(50,350-elapsed) : Math.max(900,SAMPLE_INTERVAL-elapsed));
      }
    }
    watchCamera();
    if (stopped) return stop;
    report('한글 명패 인식을 준비하고 있습니다.');
    void (async()=>{
      try {
        const ocr=await loadLibrary();
        if (stopped) return;
        const ready=await ocr.createWorker('kor',ocr.OEM.LSTM_ONLY,{
          workerPath:TESSERACT+'worker.min.js',corePath:CDN+'tesseract.js-core@6.0.0',
          langPath:CDN+'@tesseract.js-data/kor@1.0.0/4.0.0_best_int'
        });
        if (stopped) return void ready.terminate().catch(()=>{});
        worker=ready;
        await worker.setParameters({tessedit_pageseg_mode:ocr.PSM.SINGLE_LINE});
        next(0);
      } catch {
        fail('한글 명패 인식을 시작하지 못했습니다.');
      }
    })();
    return stop;
  }

  return {observe,observation,splitBorder,detectPlates,plateRegions,readPlates,sceneChanged,splitLayout};
});

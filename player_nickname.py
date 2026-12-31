"""Read the local player's nameplate, compare glyphs, and OCR the account name in memory."""
import base64
from pathlib import Path
import re
import sys
import threading
import unicodedata
import cv2
import numpy as np
from native_layout import crop_native,scale_of
from settlement_vision import white

SOURCE={'table':(265,622,380,641),'lobby':(189,107,298,131)}
WIN=(12,627,238,689)
_NICKNAME_OCR_LOCK=threading.Lock()
_NICKNAME_OCR=None

def _nickname_recognizer():
    """Return a multilingual (JA hiragana/katakana/kanji + ZH + EN) RapidOCR recognizer.

    Prefers the bundled PP-OCRv5 mobile model (18,383-char CJK+kana+Latin dict) under
    runtime/ocr-models/ so Japanese Mahjong Soul nicknames are read accurately; falls back
    to win_yaku._recognizer() if the model files are absent.
    """
    global _NICKNAME_OCR
    if _NICKNAME_OCR is not None:
        return _NICKNAME_OCR
    with _NICKNAME_OCR_LOCK:
        if _NICKNAME_OCR is not None:
            return _NICKNAME_OCR
        root=Path(__file__).resolve().parent
        model_path=root/'runtime/ocr-models/ch_PP-OCRv5_rec_mobile_infer.onnx'
        dict_path=root/'runtime/ocr-models/ppocrv5_dict.txt'
        if model_path.is_file() and dict_path.is_file():
            local=str(root/'runtime/ocr-packages')
            if local not in sys.path:
                sys.path.insert(0,local)
            from rapidocr_onnxruntime import RapidOCR
            _NICKNAME_OCR=RapidOCR(
                use_det=False,
                use_cls=False,
                rec_model_path=str(model_path),
                rec_keys_path=str(dict_path),
                rec_img_shape=[3,48,320],
                intra_op_num_threads=1,
                inter_op_num_threads=1,
            )
            return _NICKNAME_OCR
        from win_yaku import _recognizer
        _NICKNAME_OCR=_recognizer()
        return _NICKNAME_OCR

def sanitize_account_name(text):
    if not text:return None
    clean=re.sub(r'[\s\x00-\x1f<>:"/\\|?*\[\]_]+','',str(text)).strip()
    if not clean:return None
    return clean[:32]

def recognize_nickname_text(mask):
    """Run bundled multilingual RapidOCR (JA/ZH/EN) on a white-on-black nameplate mask."""
    if mask is None or mask.size==0:return None,0.0
    try:
        h,w=mask.shape[:2]
        if h<4 or w<4:return None,0.0
        target_h=max(32,min(48,h*2 if h<24 else h))
        scale=target_h/h
        resized=cv2.resize(mask,(max(8,round(w*scale)),target_h),interpolation=cv2.INTER_CUBIC)
        # Convert white-on-black mask to crisp dark-on-light text strip with border for OCR.
        inv=255-resized
        padded=cv2.copyMakeBorder(inv,8,8,12,12,cv2.BORDER_CONSTANT,value=255)
        bgr=cv2.cvtColor(padded,cv2.COLOR_GRAY2BGR)
        result,_=_nickname_recognizer()(bgr,use_det=False,use_cls=False)
        if not result:return None,0.0
        raw,score=result[0]
        score=float(score)
        if score<0.62:return None,score
        cleaned=sanitize_account_name(raw)
        if not cleaned:return None,score
        return cleaned,score
    except Exception:
        return None,0.0

def ink(image,box,kind):
    mask=white(crop_native(image,box))
    sx,sy=scale_of(image)
    if kind=='rank':
        # The third and fourth name regions can include the left stroke of
        # the score-change badge at the far right. It is clipped by the ROI.
        _,labels,stats,_=cv2.connectedComponentsWithStats(mask)
        for i,(x,y,w,h,area) in enumerate(stats[1:],1):
            if x+w==mask.shape[1] and x>mask.shape[1]-9*sx:mask[labels==i]=0
    if kind=='win':
        # The result ribbon rises towards the right. Straighten it before
        # measuring the entire name; ignore the character artwork outside it.
        h,w=mask.shape
        yy,xx=np.ogrid[:h,:w]
        mid=(659-box[1])*sy-(xx-(122-box[0])*sx)*.087
        mask[np.abs(yy-mid)>15.5*sy]=0
        rotation=cv2.getRotationMatrix2D((w/2,h/2),-5,1)
        mask=(cv2.warpAffine(mask,rotation,(w,h))>=110).astype(np.uint8)*255
    x,y,w,h=cv2.boundingRect(mask)
    if not w or h<3*sy or w<2*sx:return None
    if kind in SOURCE and (x==0 or x+w>=mask.shape[1] or y==0 or y+h>=mask.shape[0]):return None
    return mask[y:y+h,x:x+w].copy()

def soft_ink(image,box,kind):
    """Extract anti-aliased white-on-black text strip for neural OCR (preserves fine kana dakuten ゛/゜)."""
    if image is None or image.ndim!=3:return ink(image,box,kind)
    roi=crop_native(image,box)
    if roi is None or roi.size==0:return None
    sx,sy=scale_of(image)
    h,w=roi.shape[:2]
    b=roi[:,:,0].astype(np.float32);g=roi[:,:,1].astype(np.float32);r=roi[:,:,2].astype(np.float32)
    mn=np.minimum(np.minimum(b,g),r);mx=np.maximum(np.maximum(b,g),r)
    chroma=mx-mn
    soft=(np.clip((mn-120.0)*(255.0/115.0),0.0,255.0)*np.clip(1.0-np.maximum(chroma-35.0,0.0)/45.0,0.0,1.0)).astype(np.uint8)
    if kind=='rank':
        bin_mask=(soft>=90).astype(np.uint8)*255
        _,labels,stats,_=cv2.connectedComponentsWithStats(bin_mask)
        for i,(cx,cy,cw,ch,area) in enumerate(stats[1:],1):
            if cx+cw==w and cx>w-9*sx:soft[labels==i]=0
    if kind=='win':
        yy,xx=np.ogrid[:h,:w]
        mid=(659-box[1])*sy-(xx-(122-box[0])*sx)*.087
        soft[np.abs(yy-mid)>15.5*sy]=0
        rotation=cv2.getRotationMatrix2D((w/2,h/2),-5,1)
        soft=cv2.warpAffine(soft,rotation,(w,h),flags=cv2.INTER_CUBIC)
    ys,xs=np.where(soft>=90)
    if not ys.size:return None
    bx0,by0,bx1,by1=int(xs.min()),int(ys.min()),int(xs.max())+1,int(ys.max())+1
    if (by1-by0)<3*sy or (bx1-bx0)<2*sx:return None
    if kind in SOURCE and (bx0==0 or bx1>=w or by0==0 or by1>=h):return None
    pad_y=max(2,round(2*sy));pad_x=max(2,round(2*sx))
    y0=max(0,by0-pad_y);y1=min(h,by1+pad_y)
    x0=max(0,bx0-pad_x);x1=min(w,bx1+pad_x)
    return soft[y0:y1,x0:x1].copy()

def _strip_kana_marks(text):
    """Strip Japanese combining voiced/semi-voiced marks (゛/゜) for small-font fallback matching."""
    return ''.join(ch for ch in unicodedata.normalize('NFD',text) if ch not in ('\u3099','\u309a'))

def similarity(a,b):
    if a is None or b is None:return 0.
    ah,aw=a.shape;bh,bw=b.shape
    if not .80<aw*bh/(bw*ah)<1.25:return 0.
    size=(max(4,min(640,round(32*aw/ah))),32)
    def std(m):
        v=cv2.resize(m,size,interpolation=cv2.INTER_LINEAR)
        return cv2.GaussianBlur(v,(5,5),1.2).astype(np.float32)
    x,y=std(a),std(b)
    # Include the blank border for very short names (e.g. one letter).
    x,y=(cv2.copyMakeBorder(v,3,3,3,3,cv2.BORDER_CONSTANT,value=0) for v in (x,y))
    def corr(l,r):return float(cv2.matchTemplate(l,r,cv2.TM_CCOEFF_NORMED)[0,0])
    score=corr(x,y)
    if score>=.75 and size[0]>=64:
        # A long shared prefix must not hide a different last character.
        for col in np.linspace(0,x.shape[1]-32,max(2,(size[0]+15)//24),dtype=int):
            if corr(x[:,col:col+32],y[:,col:col+32])<.58:return 0.
        # Same rendering and identical prefix, but a distinct end glyph:
        # a high whole-line score alone can mistake "Kite" for "Kita".
        v=[corr(x[3:-3,col:col+16],y[3:-3,col:col+16]) for col in
           np.linspace(3,x.shape[1]-19,max(3,size[0]//7),dtype=int)]
        if max(v)>.985 and min(v)<.70:return 0.
    return score

def _edit_distance(a,b):
    if a==b:return 0
    if not a:return len(b)
    if not b:return len(a)
    prev=list(range(len(b)+1))
    for i,ca in enumerate(a,1):
        cur=[i]+[0]*len(b)
        for j,cb in enumerate(b,1):
            cur[j]=min(prev[j]+1,cur[j-1]+1,prev[j-1]+(0 if ca==cb else 1))
        prev=cur
    return prev[-1]

class Nickname:
    def __init__(self,*,ocr_fn=None):
        self.refs={};self.candidates={};self.table_checked=False
        self.text=None;self.text_source=None;self.text_score=0.0
        self._ocr_fn=ocr_fn
        self._ocr_cache={}
        self.last_ocr_match=(None,0.0)
    def _ocr(self,mask):
        fn=self._ocr_fn if self._ocr_fn is not None else recognize_nickname_text
        return fn(mask)
    def _ocr_cached(self,mask,kind):
        if mask is None or mask.size==0:return None,0.0
        thumb=cv2.resize(mask,(16,8),interpolation=cv2.INTER_AREA)
        sig=(kind,mask.shape,(thumb>90).tobytes())
        hit=self._ocr_cache.get(sig)
        if hit is not None:return hit
        res=self._ocr(mask)
        if len(self._ocr_cache)>=16:self._ocr_cache.clear()
        self._ocr_cache[sig]=res
        return res
    def match_text(self,image,box,kind,*,pixel_score=0.0):
        """OCR fallback for win/rank nameplates when pixel template matching is borderline."""
        self.last_ocr_match=(None,0.0)
        if not self.text:return 0.0
        m=soft_ink(image,box,kind)
        if m is None:m=ink(image,box,kind)
        if m is None:return 0.0
        ocr_text,ocr_score=self._ocr_cached(m,kind)
        self.last_ocr_match=(ocr_text,float(ocr_score or 0.0))
        if not ocr_text:return 0.0
        target=self.text.casefold()
        got=ocr_text.casefold()
        if got==target and ocr_score>=0.72:
            return max(0.88,float(ocr_score))
        # Japanese small-font dakuten/handakuten (e.g. かぜかぜ vs かせかせ) tolerance
        if len(target)>=2 and ocr_score>=0.72 and _strip_kana_marks(got)==_strip_kana_marks(target):
            return max(0.86,float(ocr_score)*0.95)
        if len(target)>=6 and abs(len(got)-len(target))<=1 and ocr_score>=0.82 and pixel_score>=0.55:
            if _edit_distance(got,target)<=1:
                return max(0.84,float(ocr_score)*0.95)
        return 0.0
    def _update_text(self,mask,source):
        # Never overwrite a verified lobby account name from a table-side nameplate.
        if source=='table' and self.text_source=='lobby' and self.text:return False
        if source=='table' and self.text is not None and mask.shape[0]<12:return False
        text,score=self._ocr(mask)
        if not text:return False
        prefer=(
            self.text is None
            or source=='lobby'
            or (self.text_source!='lobby' and score>self.text_score)
        )
        if prefer:
            changed=text!=self.text
            self.text=text;self.text_source=source;self.text_score=float(score)
            return changed
        return False
    def observe(self,image,source,frame_id):
        if source=='table' and self.table_checked:return False
        m=ink(image,SOURCE[source],source)
        previous=self.candidates.get(source)
        if m is None:
            self.candidates.pop(source,None);return False
        self.candidates[source]=(frame_id,m)
        if previous is None or previous[0]==frame_id or similarity(previous[1],m)<.93:return False
        if source=='table':self.table_checked=True
        ocr_mask=soft_ink(image,SOURCE[source],source)
        if ocr_mask is None:ocr_mask=m
        if similarity(self.refs.get(source),m)>.94:
            if self.text is None:
                return self._update_text(ocr_mask,source)
            return False
        # Only a new lobby observation can supersede the previous account identity.
        if source=='lobby':
            self.table_checked=False;self.refs.pop('table',None);self.candidates.pop('table',None)
            self.text=None;self.text_source=None;self.text_score=0.0
            self.refs['lobby']=m
            self._update_text(ocr_mask,'lobby')
            return True
        # source == 'table': never pop/clear a verified lobby template or account name.
        if 'lobby' in self.refs:
            if similarity(self.refs['lobby'],m)<.75:
                return False
            self.refs['table']=m
            if self.text is None:
                self._update_text(ocr_mask,'table')
            return True
        old_table=self.refs.get('table')
        if old_table is not None:
            if (m.shape[0]<12 and old_table.shape[0]>=12) or m.shape[0]<old_table.shape[0]*.75:
                return False
        self.refs['table']=m
        self._update_text(ocr_mask,'table')
        return True
    def score(self,image,box,kind):
        if not self.refs:return 0.
        m=ink(image,box,kind)
        return max(similarity(ref,m) for ref in self.refs.values())
    def pack(self):
        payload={k:base64.b64encode(cv2.imencode('.png',v)[1]).decode('ascii') for k,v in self.refs.items()}
        if self.text:
            payload['text']=self.text
            payload['textSource']=self.text_source
            payload['textScore']=round(float(self.text_score),4)
        return payload
    def restore(self,payload):
        if not isinstance(payload,dict):return
        self.refs={k:cv2.imdecode(np.frombuffer(base64.b64decode(v),np.uint8),cv2.IMREAD_GRAYSCALE) for k,v in payload.items() if k in SOURCE and isinstance(v,str)}
        restored_text=sanitize_account_name(payload.get('text'))
        if restored_text:
            self.text=restored_text
            self.text_source=payload.get('textSource')
            self.text_score=float(payload.get('textScore') or 0.0)
        elif self.text is None and self.refs:
            for src in ('lobby','table'):
                if src in self.refs and self._update_text(self.refs[src],src):break

"""Freeze confirmed discards; decode only the mutable last discard and additions.

Zero pixel-equality caching and zero full-frame image copies: uses pre-cached
row projection masks and shared empty-table reference pixel differencing on tight ROIs.
"""
from copy import deepcopy
from functools import lru_cache
import cv2
import numpy as np
from native_layout import scale_of,crop_native,pixel_box,pixel_points
from empty_table_ref import (
    DIFF_PIXEL_THRESH as _DIFF_PIXEL_THRESH,
    load_static_ref as _load_empty_table_ref,
    static_empty_roi as _empty_table_roi,
    get_empty_roi as _resolve_empty_roi,
    has_dynamic_empty_roi as _has_dynamic_empty_roi,
    has_any_dynamic_empty_ref as _has_any_dynamic_empty_ref,
    dynamic_ref_epoch as _dynamic_ref_epoch,
    reset_dynamic_empty_ref as _reset_dynamic_empty_ref,
    is_default_tabletop as _is_default_tabletop,
    table_pixel_mask as _table_pixel_mask,
    non_table_mask as _non_table_mask,
    is_divergent_from_ref,
    is_clean_empty_crop,
    set_dynamic_empty_roi,
    maybe_discover_non_default_tabletop,
)
from recognize_coded_frame import (
    decode_rivers,marker_matches_face,order_river,faces_match_polygons,
    recover_river_gaps,RIVERS,RIVER_ROWS,_project_tile_quad,_ERASE_CANONICAL,
)

def face_row(center,position):
 x,y=center
 return round((y-435)/46) if position=='self' else round((217-y)/32) if position=='opposite' else round((529-x-.10*(y-247))/53) if position=='left' else round((x-843-.10*(y-340))/57)

@lru_cache(maxsize=64)
def _row_interior_mask(image_shape,position,row):
 """Pre-cache projected interior mask for (image_shape, position, row); eliminates per-frame np.mgrid."""
 h,w=image_shape[:2]
 sx=(w-2)/1366.0;sy=(h-32)/768.0
 x0,y0,x1,y1=RIVER_ROWS[position][row]
 px=max(0,int(round((x0-1)*sx+1)));py=max(0,int(round((y0-31)*sy+31)))
 px1=min(w,int(round((x1-1)*sx+1)));py1=min(h,int(round((y1-31)*sy+31)))
 ys,xs=np.mgrid[py:py1,px:px1]
 xs=(xs-1.0)/sx+1.0;ys=(ys-31.0)/sy+31.0
 if position=='self' and row>=1:
  # Self river grows downward (+Y), matching 3D tile base & shadow direction.
  # Start the row-1/row-2 interior probe below the previous row's 3D blue base (~476 / ~522).
  lo=434.0+46.0*row;hi=456.0+46.0*row
  return (ys>=lo)&(ys<=hi)
 projection=((ys-435)/46 if position=='self' else (217-ys)/32 if position=='opposite'
             else (529-xs-.10*(ys-247))/53 if position=='left'
             else (xs-843-.10*(ys-340))/57)
 return np.abs(projection-row)<.27

def _has_valid_empty_ref(image,box,override_map=None):
 if _is_default_tabletop(image):
  return True
 shape_key=(image.shape[:2],tuple(box))
 if override_map is not None and shape_key in override_map:
  return True
 return _has_dynamic_empty_roi(image,box)

def visible_last_row(image,position,minimum,*,override_map=None):
 sx,sy=scale_of(image)
 thresh=(70 if position=='opposite' else 90)*sx*sy
 for row in range(2,minimum-1,-1):
  box=RIVER_ROWS[position][row]
  crop=crop_native(image,box)
  if not crop.size:continue
  interior=_row_interior_mask(image.shape,position,row)
  if interior.shape!=crop.shape[:2]:continue
  ref_crop=_resolve_empty_roi(image,box,override_map)
  if ref_crop is not None and ref_crop.shape==crop.shape and _has_valid_empty_ref(image,box,override_map):
   non_table=_non_table_mask(crop,ref_crop,sx,sy)
  else:
   non_table=(~_table_pixel_mask(crop,image)).astype(np.uint8)*255
   kw=max(1,round(2*sx));kh=max(1,round(2*sy))
   if kw>1 or kh>1:
    non_table=cv2.morphologyEx(non_table,cv2.MORPH_OPEN,np.ones((kh,kw),np.uint8))
  if np.count_nonzero((non_table>0)&interior)>=thresh:return row
 return minimum

def closed_row_clip(position,row):
 boundary=row-.5
 if position=='self':return np.float32([[0,0],[1368,0],[1368,435+46*boundary],[0,435+46*boundary]])
 if position=='opposite':return np.float32([[0,217-32*boundary],[1368,217-32*boundary],[1368,800],[0,800]])
 if position=='left':
  edge=lambda y:529-.10*(y-247)-53*boundary
  return np.float32([[edge(0),0],[1368,0],[1368,800],[edge(800),800]])
 edge=lambda y:843+.10*(y-340)+57*boundary
 return np.float32([[0,0],[edge(0),0],[edge(800),800],[0,800]])

def _river_tail_unchanged(image,position,old,start,row,prefix_mask_img,band,*,override_map=None):
 """Lightweight empty-table difference check on active row(s) ONLY (~0.4ms, zero ArUco).

 Verifies against the cached empty-table ROI reference:
  1) If river is empty: no non-table tile patch in active row(s).
  2) If river is non-empty:
     - Last tile polygon still deviates significantly from the empty table;
     - After masking prefix + last tile polygons, NO new non-table patch remains in active row(s).
 """
 px,py,px1,py1=pixel_box(image,band)
 crop=image[py:py1,px:px1]
 if not crop.size:return False
 if not _has_valid_empty_ref(image,band,override_map):return False
 ref_crop=_resolve_empty_roi(image,band,override_map)
 if ref_crop is None or ref_crop.shape!=crop.shape:return False
 sx,sy=scale_of(image)
 non_table=_non_table_mask(crop,ref_crop,sx,sy)

 if prefix_mask_img is not None and prefix_mask_img.shape==non_table.shape:
  non_table[prefix_mask_img>0]=0

 # Sensitive thresholds: especially for far-side opposite small tiles with dense dark ArUco blocks.
 comp_thresh=(45 if position=='opposite' else 65)*sx*sy
 total_thresh=(65 if position=='opposite' else 85)*sx*sy

 tiles=old.get('tiles',[])
 if not tiles:
  nz=int(np.count_nonzero(non_table))
  if nz==0:return True
  if nz>=total_thresh:return False
  contours,_=cv2.findContours(non_table,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
  return not any(cv2.contourArea(c)>=comp_thresh for c in contours)

 # Non-empty river: verify last tile's core ArUco interior is still present (deviates from empty table).
 # Using the decoded marker interior (instead of the outer face box) prevents an adjacent
 # tile's +Y 3D base/shadow from masquerading as a called-away (CHI/PENG/GANG) tail tile.
 last_tile=tiles[-1]
 if last_tile.get('sideways') is None:return False
 core_pts=np.round(pixel_points(cv2.convexHull(np.asarray(last_tile['corners'],dtype=np.float32)).reshape(-1,2),image)-[px,py]).astype(np.int32)
 core_mask=np.zeros_like(non_table)
 cv2.fillConvexPoly(core_mask,core_pts,255)
 if prefix_mask_img is not None and prefix_mask_img.shape==core_mask.shape:
  core_mask[prefix_mask_img>0]=0
 core_area=int(np.count_nonzero(core_mask))
 if core_area<30*sx*sy:return False
 present_diff=int(np.count_nonzero(non_table&(core_mask>0)))
 if present_diff<0.55*core_area:
  return False

 last_erase=_project_tile_quad(last_tile,_ERASE_CANONICAL)
 if last_erase is None:last_erase=np.asarray(last_tile['corners'],dtype=np.float32)
 last_ext=np.vstack([last_erase,last_erase+np.float32([0,18])])
 last_pts=np.round(pixel_points(cv2.convexHull(np.float32(last_ext)).reshape(-1,2),image)-[px,py]).astype(np.int32)
 last_mask=np.zeros_like(non_table)
 cv2.fillConvexPoly(last_mask,last_pts,255)
 dil_k=np.ones((max(1,round(7*sy)),max(1,round(5*sx))),np.uint8)
 dil=cv2.dilate(last_mask,dil_k,iterations=1)
 non_table[dil>0]=0
 nz=int(np.count_nonzero(non_table))
 if nz==0:return True
 if nz>=total_thresh:return False
 contours,_=cv2.findContours(non_table,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
 return not any(cv2.contourArea(c)>=comp_thresh for c in contours)

def _prefer_retry_entry(base,retried):
 if retried is None:return False
 if retried.get('complete') and not base.get('complete'):return True
 if base.get('complete'):return False
 base_rej=len(base.get('rejected') or ())
 ret_rej=len(retried.get('rejected') or ())
 base_n=len(base.get('tiles') or ())
 ret_n=len(retried.get('tiles') or ())
 if ret_n>base_n and ret_rej<=base_rej:return True
 if ret_n==base_n and ret_rej<base_rej:return True
 if ret_n==base_n and ret_rej==base_rej and base.get('layout_gap') and not retried.get('layout_gap'):return True
 return False

class RiverTail:
 def __init__(self,position):
  self.position=position;self.empty_ref_override={};self.empty_ref_epoch=_dynamic_ref_epoch();self.reset()
 def reset(self):
  self.identity=None;self.previous=None;self.closed_cache=None
  self.tail_vacated=False;self.shrink_streak=0
  self.empty_ref_override.clear();self.empty_ref_epoch=_dynamic_ref_epoch()
 def _sync_empty_ref_override(self,image):
  if _is_default_tabletop(image):
   self.empty_ref_override.clear()
   if _has_any_dynamic_empty_ref(image.shape[:2]):
    _reset_dynamic_empty_ref()
   self.empty_ref_epoch=_dynamic_ref_epoch()
   return
  epoch=_dynamic_ref_epoch()
  if epoch!=self.empty_ref_epoch:
   self.empty_ref_override.clear()
   self.empty_ref_epoch=epoch
 def _maybe_refresh_empty_ref(self,image,entry,*,force=False):
  # Strict policy: only non-default tabletop skins may capture dynamic empty-table refs.
  # On the default blue tabletop preset, always rely on the clean static preset reference.
  if _is_default_tabletop(image):
   self.empty_ref_override.clear()
   if _has_any_dynamic_empty_ref(image.shape[:2]):
    _reset_dynamic_empty_ref()
   self.empty_ref_epoch=_dynamic_ref_epoch()
   return
  if entry.get('tiles') or entry.get('rejected') or not entry.get('complete'):return
  full_box=RIVERS[self.position]
  full_c=crop_native(image,full_box)
  if not full_c.size or not is_clean_empty_crop(full_c,image,ignore_dynamic_refs=True):return
  boxes=list(RIVER_ROWS[self.position])
  band0=boxes[0]
  crop0=crop_native(image,band0)
  if not crop0.size:return
  ref0=_resolve_empty_roi(image,band0,self.empty_ref_override)
  if not force and not is_divergent_from_ref(crop0,ref0):return
  shape_key=image.shape[:2]
  for r0 in range(3):
   for r1 in range(r0,3):
    bs=boxes[r0:r1+1]
    b=(min(x[0] for x in bs),min(x[1] for x in bs),max(x[2] for x in bs),max(x[3] for x in bs))
    c=crop_native(image,b)
    if c.size:
     self.empty_ref_override[(shape_key,b)]=c.copy()
     set_dynamic_empty_roi(shape_key,b,c)
  self.empty_ref_override[(shape_key,full_box)]=full_c.copy()
  set_dynamic_empty_roi(shape_key,full_box,full_c)
  self.empty_ref_epoch=_dynamic_ref_epoch()
 def read(self,image,identity,retry_scales=True,now=None,force_decode=False):
  self._sync_empty_ref_override(image)
  valid=identity is not None and identity[0] is not None
  if self.previous is None or (valid and identity!=self.identity):
   if valid and identity!=self.identity:
    self.empty_ref_override.clear()
   result=decode_rivers(image,False,[self.position])
   if retry_scales and not result[self.position]['complete']:
    retried=decode_rivers(image,True,[self.position]).get(self.position)
    if _prefer_retry_entry(result[self.position],retried):
     result[self.position]=retried
   self._sync_empty_ref_override(image)
   for entry in result.values():
    entry['recognition_mode']='full';entry['full_check_reason']='initial-river-history'
    entry['defer_unread_to_next_frame']=False;entry['fast_path_reused']=False
   if valid and all(e['complete'] for e in result.values()):
    self.previous=deepcopy(result);self.identity=identity
    self._maybe_refresh_empty_ref(image,result[self.position],force=True)
   return result
  old=self.previous[self.position]
  last=max((t['row'] for t in old['tiles']),default=0)
  row=visible_last_row(image,self.position,last,override_map=self.empty_ref_override)
  if row<last and sum(t['row']==last for t in old['tiles'])>1:
   row=last
  start=row
  if row>last and (row>last+1 or sum(t['row']==last for t in old['tiles'])<6):start=last
  probe_next=row==last and last in (0,1) and any(t['row']==last and t['column']==5 for t in old['tiles'])
  if probe_next:
   row=last+1
  prefix=deepcopy([t for i,t in enumerate(old['tiles']) if t['row']<start or i<len(old['tiles'])-1])
  band_boxes=RIVER_ROWS[self.position][start:row+1]
  band=(min(b[0] for b in band_boxes),min(b[1] for b in band_boxes),max(b[2] for b in band_boxes),max(b[3] for b in band_boxes))
  key=(image.shape,self.identity,start,row,probe_next,tuple((t['tile'],tuple(t['center'])) for t in prefix))
  if self.closed_cache is None or self.closed_cache[0]!=key:
   polygons=[];boxes=[];masks=[];erase_masks=[]
   for tile in prefix:
    matches=[p for p in old.get('face_polygons',[]) if marker_matches_face(tile,p) and sum(marker_matches_face(t,p) for t in old['tiles'])==1]
    poly=np.float32(matches[0] if len(matches)==1 else tile['corners'])
    hull=cv2.convexHull(poly).reshape(-1,2)
    if tile['row']<start or probe_next:
     area,clipped=cv2.intersectConvexConvex(hull,closed_row_clip(self.position,start+1 if probe_next else start))
     mask_poly=clipped.reshape(-1,2) if 0<area<=cv2.contourArea(hull)*1.001 else hull
    else:mask_poly=hull
    masks.append(mask_poly)
    erase_quad=_project_tile_quad(tile,_ERASE_CANONICAL)
    if erase_quad is None:erase_quad=np.asarray(tile['corners'],dtype=np.float32)
    ext_quad=np.vstack([erase_quad,erase_quad+np.float32([0,18])])
    erase_hull=cv2.convexHull(np.float32(ext_quad)).reshape(-1,2)
    erase_masks.append(erase_hull)
    polygons.append(poly.tolist());boxes.append(list(cv2.boundingRect(poly)))
   px,py,px1,py1=pixel_box(image,band)
   prefix_mask_img=np.zeros((max(0,py1-py),max(0,px1-px)),dtype=np.uint8)
   if prefix_mask_img.size:
    if start>0:
     clip_pts=np.round(pixel_points(closed_row_clip(self.position,start),image)-[px,py]).astype(np.int32)
     cv2.fillConvexPoly(prefix_mask_img,clip_pts,255)
    if erase_masks:
     poly_mask=np.zeros_like(prefix_mask_img)
     for poly in erase_masks:
      pts=np.round(pixel_points(poly,image)-[px,py]).astype(np.int32)
      cv2.fillConvexPoly(poly_mask,cv2.convexHull(pts),255)
     sx,sy=scale_of(image)
     poly_mask=cv2.dilate(poly_mask,np.ones((max(1,round(11*sy)),max(1,round(7*sx))),np.uint8),iterations=1)
     prefix_mask_img[poly_mask>0]=255
   self.closed_cache=(key,polygons,boxes,masks,erase_masks,prefix_mask_img)
  _,polygons,boxes,masks,erase_masks,prefix_mask_img=self.closed_cache

  # Empty-table difference fast path: skip ArUco only when not forced, tail not vacated,
  # and active row matches the empty-table reference outside confirmed tiles.
  if not force_decode and not self.tail_vacated and (row==last or probe_next):
   if _river_tail_unchanged(image,self.position,old,start,row,prefix_mask_img,band,override_map=self.empty_ref_override):
    reused=deepcopy(self.previous)
    reused[self.position]['fast_path_reused']=True
    return reused

  # Mask immutable prefix polygons strictly inside the small active-row ROI (ZERO full-image copy!).
  mask_list=list(masks)
  if start>0:
   mask_list.append(closed_row_clip(self.position,start))
  epoch_before=_dynamic_ref_epoch()
  result=decode_rivers(
   image,False,[self.position],
   {self.position:(start,row) if start!=row else row},
   mask_polygons_by_seat={self.position:mask_list},
   erase_polygons_by_seat={self.position:erase_masks},
  )
  self._sync_empty_ref_override(image)
  if _dynamic_ref_epoch()!=epoch_before and not result[self.position]['tiles'] and result[self.position]['complete']:
   # Dynamic empty-table ref just self-healed during decode_rivers: stale `row` from
   # the poisoned ref must not trigger a false `phantom_outer_row` conflict.
   row=visible_last_row(image,self.position,last,override_map=self.empty_ref_override)
   start=row if row<=last else last
  entry=result[self.position]
  entry['fast_path_reused']=False
  tail=[t for t in entry['tiles'] if start<=t['row']<=row and not any(marker_matches_face(t,p) for p in polygons)]
  faces=[p for p in entry.get('face_polygons',[]) if any(marker_matches_face(t,p) for t in tail) or start<=face_row(np.mean(p,axis=0),self.position)<=row]
  tail_valid=faces_match_polygons(tail,faces)
  entry['tiles']=prefix+tail
  entry['face_polygons']=polygons+faces
  entry['face_boxes']=boxes+[list(cv2.boundingRect(np.float32(p))) for p in faces]
  entry['face_count']=len(entry['face_polygons'])
  entry['recognition_mode']='last-row';entry['active_row']=max((t['row'] for t in tail),default=last) if probe_next else row;entry['active_start_row']=start;entry['reused_prefix_count']=len(prefix);entry['reused_face_count']=len(polygons)
  entry['prefix_geometry_source']='retained-confirmed-discard-outlines'
  entry['defer_unread_to_next_frame']=False
  entry['history_before_active_row_unobserved']=old.get('history_before_active_row_unobserved',False)
  if start<row and not probe_next:entry['old_row_conflict_reason']='new row appeared before previous row was fully confirmed'
  entry['rejected']=[t for t in entry.get('rejected',[]) if start<=face_row(t['center'],self.position)<=row]
  order_river(entry,self.position)
  if entry.get('layout_gap') and recover_river_gaps(image,self.position,entry):
   entry['face_count']=len(entry.get('face_polygons',[]))
   tail_valid=faces_match_polygons(entry['tiles'],entry.get('face_polygons',[]))
  missing_multiple=len(entry['tiles'])<len(old['tiles'])-1
  entry['prefix_missing']=missing_multiple or not preserves_closed_prefix(old,entry)
  phantom_outer_row=bool(entry.get('old_row_conflict_reason')) and not any(t['row']==row for t in tail)
  entry['phantom_outer_row']=phantom_outer_row
  entry['complete']=not entry['prefix_missing'] and not entry['rejected'] and tail_valid and not entry.get('layout_gap') and not phantom_outer_row
  if len(entry['tiles'])<len(old['tiles']) or (
   old['tiles'] and len(entry['tiles'])>=len(old['tiles']) and entry['tiles'][len(old['tiles'])-1]['tile']!=old['tiles'][-1]['tile']
  ):
   self.tail_vacated=True
  if valid and identity==self.identity and entry['complete']:
   if len(entry['tiles'])>=len(old['tiles']):
    self.previous=deepcopy(result);self.tail_vacated=False;self.shrink_streak=0
   elif len(entry['tiles'])==len(old['tiles'])-1:
    # A called-away tail tile (CHI/PENG/GANG) legitimately shrinks the river by 1.
    # Confirm on 2 consecutive complete frames before shrinking `self.previous`, while
    # `self.tail_vacated=True` already blocks stale reuse on frame 1.
    self.shrink_streak+=1
    if self.shrink_streak>=2:
     self.previous=deepcopy(result);self.closed_cache=None
     self.tail_vacated=False;self.shrink_streak=0
   else:
    self.shrink_streak=0
  else:
   self.shrink_streak=0
  return result

 def accept_refined(self,entry,image,identity):
  if self.previous is not None and identity==self.identity:
   missing=not preserves_closed_prefix(self.previous[self.position],entry)
   was_missing=entry.get('prefix_missing',False)
   entry['prefix_missing']=missing
   if missing or entry.get('phantom_outer_row'):entry['complete']=False
   elif was_missing:
    entry['complete']=not entry.get('layout_gap') and not entry.get('rejected') and not entry.get('phantom_outer_row') and active_faces_match(entry)
  if self.previous is not None and self.identity==identity and len(entry.get('tiles',[]))<len(self.previous[self.position]['tiles']):
   self.tail_vacated=True
   return
  if entry.get('complete') and not entry.get('prefix_missing') and not entry.get('phantom_outer_row') and identity is not None and identity[0] is not None:
   self.previous={self.position:deepcopy(entry)};self.identity=identity
   self.tail_vacated=False;self.shrink_streak=0

def active_faces_match(entry):
 n=entry.get('reused_prefix_count',0) if entry.get('recognition_mode')=='last-row' else 0
 f=entry.get('reused_face_count',0) if n else 0
 return faces_match_polygons(entry['tiles'][n:],entry.get('face_polygons',[])[f:])

def preserves_closed_prefix(old,entry):
 old_tiles=old.get('tiles',[])
 if not old_tiles:return True
 # Normally old[:-1] is immutable while old[-1] may be called away (CHI/PENG/GANG).
 # Once a higher-row discard appears (row > old[-1]['row']), the previous row was
 # already filled and old[-1] (e.g. column 5 of row 0 during a row-1 riichi) MUST
 # remain in place instead of being dropped or overwritten by the row-1 tile.
 last_old_row=old_tiles[-1].get('row',0)
 has_higher_row=any(t.get('row',0)>last_old_row for t in entry.get('tiles',[]))
 required=old_tiles if has_higher_row else old_tiles[:-1]
 for t in required:
  if not any(t['tile']==q['tile'] and np.linalg.norm(np.asarray(t['center'])-q['center'])<6 for q in entry.get('tiles',[])):
   return False
 return True

class IncrementalRivers:
 def __init__(self):
  from concurrent.futures import ThreadPoolExecutor
  self.pool=ThreadPoolExecutor(max_workers=2)
  self.states={p:RiverTail(p) for p in ('self','opposite','left','right')}
 def reset(self):
  for state in self.states.values():state.reset()
 def read(self,image,identity,retry_scales=True,now=None,exclude_position=None,force_decode=False,positions=None):
  targets=[p for p in self.states if p!=exclude_position and (positions is None or p in positions)]
  valid=identity is not None and identity[0] is not None
  # On initial/new round full read, decode all target rivers together so non-default
  # tabletop skins are discovered across >=2 empty seats before completeness checks.
  if positions is None and all(self.states[p].previous is None or (valid and identity!=self.states[p].identity) for p in targets):
   for p in targets:
    self.states[p]._sync_empty_ref_override(image)
    if valid and identity!=self.states[p].identity:
     self.states[p].empty_ref_override.clear()
   result=decode_rivers(image,False,targets)
   if retry_scales:
    incomplete=[p for p,entry in result.items() if not entry['complete']]
    if incomplete:
     retried=decode_rivers(image,True,incomplete)
     for p in incomplete:
      if _prefer_retry_entry(result[p],retried.get(p)):
       result[p]=retried[p]
   for p,entry in result.items():
    self.states[p]._sync_empty_ref_override(image)
    entry['recognition_mode']='full';entry['full_check_reason']='initial-river-history'
    entry['defer_unread_to_next_frame']=False;entry['fast_path_reused']=False
    if valid and entry['complete']:
     self.states[p].previous={p:deepcopy(entry)};self.states[p].identity=identity
     self.states[p]._maybe_refresh_empty_ref(image,entry,force=True)
   return result
  jobs=[self.pool.submit(self.states[p].read,image,identity,retry_scales,now,force_decode) for p in targets]
  result={}
  try:
   for job in jobs:result.update(job.result())
  finally:
   for job in jobs:
    try:job.result()
    except Exception:pass
  return result

 def accept_refined(self,rivers,image,identity):
  for p,entry in rivers.items():self.states[p].accept_refined(entry,image,identity)

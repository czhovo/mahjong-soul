"""Track each visible concealed tile separately; never read concealed faces."""
import cv2
import numpy as np
from tile_back_model import sample_tile_back,tile_back_mask
from empty_table_ref import sample_table_palette_lab,table_pixel_mask

def remember_tiles(image,centers,position,scale=(1,1)):
    axis=0 if position=='opposite' else 1
    sx,sy=scale
    back_model=sample_tile_back(image)
    table_palette=sample_table_palette_lab(image)
    ordered=sorted(centers,key=lambda p:p[axis]);tiles=[]
    for i,(x,y) in enumerate(ordered):
        spans=[abs(ordered[j][axis]-ordered[i][axis]) for j in (i-1,i+1) if 0<=j<len(ordered)]
        pitch=min(spans) if spans else 30*(sx if axis==0 else sy)
        # Include tile edges, not only a uniform center patch.
        w,h=(max(round(12*sx),int(pitch*.9)),round(30*sy)) if axis==0 else (round(26*sx),max(round(12*sy),int(pitch*.85)))
        x0,y0=round(x-w/2),round(y-h/2)
        if x0<0 or y0<0 or x0+w>image.shape[1] or y0+h>image.shape[0]:return None
        patch=image[y0:y0+h,x0:x0+w]
        if tile_back_mask(patch,back_model).mean()<.2:return None
        tiles.append({'index':i,'center':[x,y],'box':[x0,y0,w,h],
                      'template':patch.copy(),'pitch':pitch})
    return {'axis':axis,'tiles':tiles,'scale':scale,'tile_back_model':back_model,'table_palette_lab':table_palette}

def locate_tiles(image,reference):
    if not reference:return {'complete':False,'tiles':[]}
    axis=reference['axis'];out=[]
    table_palette=reference.get('table_palette_lab')
    if table_palette is None:
        table_palette=sample_table_palette_lab(image)
    for tile in reference['tiles']:
        x,y,w,h=tile['box'];margin=round(tile['pitch']*.48)
        sx,sy=reference.get('scale',(1,1));dx,dy=(margin,round(4*sy)) if axis==0 else (round(8*sx),margin)
        x0,y0=max(0,x-dx),max(0,y-dy)
        search=image[y0:min(image.shape[0],y+h+dy),x0:min(image.shape[1],x+w+dx)]
        if search.shape[0]<h or search.shape[1]<w:return {'complete':False,'tiles':out}
        result=cv2.matchTemplate(search,tile['template'],cv2.TM_SQDIFF_NORMED)
        error,_,point,_=cv2.minMaxLoc(result)
        cx,cy=x0+point[0]+w/2,y0+point[1]+h/2
        patch=image[y:y+h,x:x+w]
        back_model=reference.get('tile_back_model') or sample_tile_back(image)
        old_back=tile_back_mask(tile['template'],back_model)
        table=table_pixel_mask(patch,image,table_palette_lab=table_palette)
        changed=np.max(cv2.absdiff(patch,tile['template']),axis=2)>=20
        exposed=old_back&table&changed
        # A visible table gap can explain a missing original tile; an
        # unrecognized or occluded patch cannot. Record the actual position.
        min_gap=max(1,round(3*(sy if axis==0 else sx)))
        gap=bool(np.any(exposed.sum(axis=0 if axis==0 else 1)>=min_gap))
        status='visible' if error<=.12 else 'vacated' if gap else 'occluded'
        out.append({'index':tile['index'],'center':[round(cx,2),round(cy,2)],
                    'box':[x0+point[0],y0+point[1],w,h],
                    'score':round(max(0,1-error)*100,2),'status':status})
    visible=[t for t in out if t['status']=='visible']
    for i,tile in enumerate(visible):
        for other in visible[i+1:]:
            if abs(tile['center'][axis]-other['center'][axis])<min(reference['tiles'][tile['index']]['pitch'],reference['tiles'][other['index']]['pitch'])*.45:
                tile['status']=other['status']='ambiguous'
    return {'complete':all(t['status'] in ('visible','vacated') for t in out),'tiles':out}

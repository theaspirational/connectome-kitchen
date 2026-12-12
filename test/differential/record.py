"""Tagged JSON for the deployment corpus and the compiled module runner."""
import base64, io, json
from pathlib import Path

def canonical(value):return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=True)
def encode(value,seen=None):
 seen=set() if seen is None else seen
 if value is None or isinstance(value,(str,bool,int)):return value
 if isinstance(value,float):return {'$float':repr(value)}
 if isinstance(value,Path):return {'$path':str(value)}
 if isinstance(value,bytes):return {'$bytes':base64.b64encode(value).decode()}
 if isinstance(value,(io.BytesIO,io.StringIO)):
  return {'$stream':encode(value.getvalue()),'position':value.tell()}
 if isinstance(value,io.IOBase):return {'$open-stream':{'name':encode(value.name),'position':value.tell() if value.seekable() else None}}
 if id(value) in seen:return {'$cycle':type(value).__name__}
 seen.add(id(value))
 try:
  if isinstance(value,(list,tuple)):return [encode(x,seen) for x in value]
  if isinstance(value,dict):return {'$mapping':[[encode(k,seen),encode(v,seen)] for k,v in value.items()]}
  if callable(value):return {'$fake':getattr(value,'__module__',type(value).__module__)+'.'+getattr(value,'__qualname__',type(value).__qualname__)}
  return {'$object':type(value).__module__+'.'+type(value).__qualname__}
 finally:seen.remove(id(value))

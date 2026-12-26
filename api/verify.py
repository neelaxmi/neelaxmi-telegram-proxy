"""
NEELAXMI SymPy verifier (Vercel Python function: POST /api/verify)
The AI answer carries one machine-readable line: VERIFY: {"op": "...", ...}
This function recomputes that claim with SymPy and says whether the answer is right.
"""
import hashlib, json, os, re, signal
from http.server import BaseHTTPRequestHandler
import sympy as sp
from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application, convert_xor

MAX_LEN = 240
TIME_LIMIT = 7
FUNCS = {
    "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "cot": sp.cot, "sec": sp.sec, "csc": sp.csc,
    "asin": sp.asin, "acos": sp.acos, "atan": sp.atan, "sinh": sp.sinh, "cosh": sp.cosh, "tanh": sp.tanh,
    "exp": sp.exp, "log": sp.log, "ln": sp.log, "sqrt": sp.sqrt, "cbrt": sp.cbrt, "Abs": sp.Abs, "abs": sp.Abs,
    "factorial": sp.factorial, "binomial": sp.binomial, "gcd": sp.gcd, "lcm": sp.lcm, "floor": sp.floor,
    "ceiling": sp.ceiling, "Rational": sp.Rational, "pi": sp.pi, "E": sp.E, "e": sp.E, "oo": sp.oo, "I": sp.I,
}
IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
FORBIDDEN_CHARS = re.compile(r"[^0-9A-Za-z_+\-*/^().,=<>!\s]")
TRANSFORMS = standard_transformations + (implicit_multiplication_application, convert_xor)
class Skip(Exception): pass
def _check_text(s):
    s = str(s).strip()
    if not s or len(s) > MAX_LEN: raise Skip("empty or too long")
    if FORBIDDEN_CHARS.search(s) or "__" in s: raise Skip("unsupported characters")
    if re.search(r"(?<!\d)\.|\.(?!\d)", s): raise Skip("attribute access not allowed")
    return s
def _symbols(s):
    local = dict(FUNCS)
    for name in IDENT.findall(s):
        if name not in local:
            if len(name) > 2: raise Skip("unknown name: " + name[:20])
            local[name] = sp.Symbol(name)
    return local
SAFE_GLOBALS = {"__builtins__": {}}
for _n in ("Integer", "Float", "Rational", "Symbol", "Function", "Number", "S"): SAFE_GLOBALS[_n] = getattr(sp, _n)
def _guard_size(s):
    if re.search(r"\d{13,}", s): raise Skip("number too large")
    if re.search(r"\*\*\s*\(?\s*[-+]?\s*\d{4,}", s): raise Skip("exponent too large")
    if re.search(r"\*\*[^+\-,=<>]*\*\*", s): raise Skip("power tower")
    for m in re.finditer(r"(?:factorial|binomial)\s*\(\s*(\d+)", s):
        if int(m.group(1)) > 400: raise Skip("factorial too large")
def P(s):
    s = _check_text(s).replace("^", "**"); _guard_size(s)
    return parse_expr(s, local_dict=_symbols(s), global_dict=dict(SAFE_GLOBALS), transformations=TRANSFORMS, evaluate=True)
def _sym(name):
    name = _check_text(name)
    if not re.fullmatch(r"[A-Za-z]{1,2}", name): raise Skip("bad variable")
    return sp.Symbol(name)
def _same(a, b):
    d = sp.simplify(a - b)
    if d == 0: return True
    try:
        free = sorted((a - b).free_symbols, key=str)
        if not free: return abs(complex(sp.N(a-b))) <= 1e-7 * max(1.0, abs(complex(sp.N(a))))
        import random
        random.seed(7)
        for _ in range(5):
            pt = {s: sp.Rational(random.randint(2,40), random.randint(3,17)) for s in free}
            va, vb = complex(sp.N(a.subs(pt))), complex(sp.N(b.subs(pt)))
            if abs(va-vb) > 1e-7 * max(1.0, abs(va)): return False
        return True
    except Exception: return False
def _fmt(x): return str(x)[:160]
def _answers(v):
    if isinstance(v, (list, tuple)): return [P(x) for x in v][:10]
    if isinstance(v, str) and "," in v and "(" not in v: return [P(x) for x in v.split(",")][:10]
    return [P(v)]
def op_value(c):
    got, want = P(c["expr"]), P(c["ans"])
    return _same(got,want), _fmt(sp.nsimplify(sp.simplify(got)) if got.is_number else sp.simplify(got))
def op_equal(c):
    a,b=P(c["a"]),P(c["b"]); return _same(a,b),_fmt(sp.simplify(a-b))
def op_diff(c):
    x=_sym(c["var"]); d=sp.diff(P(c["expr"]),x); return _same(d,P(c["ans"])),_fmt(sp.simplify(d))
def op_integrate(c):
    x=_sym(c["var"]); f=P(c["expr"])
    if "lo" in c and "hi" in c:
        val=sp.integrate(f,(x,P(c["lo"]),P(c["hi"]))); return _same(val,P(c["ans"])),_fmt(sp.simplify(val))
    ok=_same(sp.diff(P(c["ans"]),x),f); return ok,_fmt(sp.integrate(f,x))+" + C"
def op_solve(c):
    x=_sym(c["var"]); eq=_check_text(c["eq"])
    if "=" in eq.replace("==","=") and not re.search(r"[<>!]",eq):
        lhs,rhs=eq.replace("==","=").split("=",1); expr=P(lhs)-P(rhs)
    else: expr=P(eq)
    mine=_answers(c["ans"]); real=sp.solveset(expr,x,domain=sp.S.Reals); comp=sp.solveset(expr,x,domain=sp.S.Complexes)
    shown=_fmt(real if real != sp.S.EmptySet else comp)
    def covers(sol_set):
        if not isinstance(sol_set,sp.FiniteSet): return all(sol_set.contains(m)==True for m in mine)
        theirs=list(sol_set); return len(theirs)==len(mine) and all(any(_same(m,t) for t in theirs) for m in mine)
    return (covers(real) or covers(comp)),shown
OPS={"value":op_value,"equal":op_equal,"diff":op_diff,"integrate":op_integrate,"solve":op_solve}
class _Timeout(Exception): pass
def _alarm(_sig,_frm): raise _Timeout()
def verify(claim):
    try:
        fn=OPS.get(str(claim.get("op","")))
        if not fn: return {"verdict":"skip","detail":"unknown op"}
        try: signal.signal(signal.SIGALRM,_alarm); signal.alarm(TIME_LIMIT)
        except Exception: pass
        try: ok,computed=fn(claim)
        finally:
            try: signal.alarm(0)
            except Exception: pass
        return {"verdict":"match" if ok else "mismatch","computed":computed}
    except Skip as e: return {"verdict":"skip","detail":str(e)}
    except _Timeout: return {"verdict":"skip","detail":"timeout"}
    except Exception as e: return {"verdict":"skip","detail":type(e).__name__}
def _secret():
    s=os.environ.get("VERIFY_SECRET","").strip()
    if s: return s
    return hashlib.sha256(("verify:"+os.environ.get("BOT_TOKEN","")).encode()).hexdigest()[:32]
class handler(BaseHTTPRequestHandler):
    def _send(self,code,obj):
        data=json.dumps(obj).encode(); self.send_response(code); self.send_header("content-type","application/json"); self.send_header("content-length",str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_POST(self):
        try:
            if self.headers.get("x-verify-secret","") != _secret() or not os.environ.get("BOT_TOKEN",os.environ.get("VERIFY_SECRET")): return self._send(401,{"error":"unauthorized"})
            n=int(self.headers.get("content-length","0") or 0)
            if n<=0 or n>4000: return self._send(400,{"error":"bad size"})
            claim=json.loads(self.rfile.read(n).decode("utf-8"))
            if not isinstance(claim,dict): return self._send(400,{"error":"bad body"})
            return self._send(200,verify(claim))
        except Exception: return self._send(400,{"error":"bad request"})
    def do_GET(self): self._send(200,{"ok":True,"sympy":sp.__version__})

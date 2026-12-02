"""Exo v3 semantic oracle (milestone 1).

Evaluates the same query as src/exo/kernel.js, but parses with independent
implementations: Python's csv, json, tomllib and xml.etree, PyYAML, and pip's
own requirements-file reader with packaging's PEP 508 parser. The engine
accepts a kernel result only when this oracle returns the same value.

Reads {"query": ..., "text": ...} on stdin; writes {"value": ...} or {"error": ...}.
"""
import json
import math
import re
import sys
from decimal import Decimal

MAX_DEPTH = 128
MAX_NODES = 150_000
MAX_SAFE_INTEGER = 2**53 - 1

NUM = re.compile(r'^\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$')


def split_lines(text):
    if re.search(r'\r(?!\n)', text):
        raise ValueError('unsupported bare carriage return')
    lines = re.split(r'\r?\n', text)
    if not text or text.endswith('\n'):
        lines.pop()
    return lines


def records(text, fmt):
    import csv
    import io
    csv.field_size_limit(2**31 - 1)
    options = {'delimiter': '\t', 'quoting': csv.QUOTE_NONE} if fmt == 'tsv' else {}
    rows = [r for r in csv.reader(io.StringIO(text, newline=''), strict=True, **options) if r]
    if not rows:
        raise ValueError('missing header')
    header, data = rows[0], rows[1:]
    if any(not h.strip() for h in header) or len(set(header)) != len(header):
        raise ValueError('empty or duplicate header name')
    out = []
    for i, r in enumerate(data, 1):
        if len(r) != len(header):
            raise ValueError(f'record {i} has {len(r)} fields; the header has {len(header)}')
        out.append(dict(zip(header, r)))
    return out


def load_yaml(text):
    import yaml
    base = getattr(yaml, 'CSafeLoader', yaml.SafeLoader)

    class Loader(base):
        def flatten_mapping(self, node):
            if not getattr(node, '_checked_explicit_keys', False):
                seen = set()
                for key, _ in node.value:
                    if key.tag == 'tag:yaml.org,2002:merge':
                        k = None
                    else:
                        k = self.construct_object(key)
                        if not isinstance(k, str):
                            raise ValueError('YAML map keys must be strings')
                    if k in seen:
                        raise ValueError('duplicate YAML map key')
                    seen.add(k)
                node._checked_explicit_keys = True
            return super().flatten_mapping(node)

    Loader.yaml_implicit_resolvers = {
        k: [(tag, rx) for tag, rx in v if tag != 'tag:yaml.org,2002:timestamp']
        for k, v in base.yaml_implicit_resolvers.items()
    }
    default_float = base.yaml_constructors['tag:yaml.org,2002:float']

    def yaml_float(loader, node):
        value = default_float(loader, node)
        source = node.value.replace('_', '')
        if ':' in source:
            raise ValueError('sexagesimal YAML decimals are unsupported')
        if math.isfinite(value):
            return exact_float(source)
        raise ValueError('non-finite number')

    Loader.add_constructor('tag:yaml.org,2002:float', yaml_float)
    docs = list(yaml.load_all(text, Loader=Loader))
    return None if not docs else docs[0] if len(docs) == 1 else docs


def local(name):
    return name.split('}', 1)[1] if name.startswith('{') else name


def element(e):
    attrs = {local(k): v for k, v in e.attrib.items()}
    if len(attrs) != len(e.attrib):
        raise ValueError('ambiguous XML attribute local name')
    return {
        'tag': local(e.tag),
        'attrs': attrs,
        'text': ''.join([e.text or ''] + [c.tail or '' for c in e]).strip(),
        'children': [element(c) for c in e if isinstance(c.tag, str)],
    }


def load_xml(text):
    markup = re.sub(r'<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>', '', text)
    if re.search(r'<!DOCTYPE|<!ENTITY|<\?(?!xml\s)', markup, re.I):
        raise ValueError('unsupported XML declaration or processing instruction')
    import xml.etree.ElementTree as ET
    return element(ET.fromstring(text))


def requirements(text):
    from packaging.requirements import Requirement
    from packaging.utils import canonicalize_name
    from pip._internal.req.req_file import break_args_options, ignore_comments, join_lines
    out = []
    for n, line in ignore_comments(join_lines(enumerate(split_lines(text), start=1))):
        if '${' in line:
            raise ValueError('requirements environment substitution is unsupported')
        args, options = break_args_options(line)
        if args.strip():
            r = Requirement(args)
            if options.strip() and not re.fullmatch(
                r'(?:--hash(?:=|\s+)(?:sha256:[a-f\d]{64}|sha384:[a-f\d]{96}|sha512:[a-f\d]{128})(?:\s+|$))+',
                options.strip(), re.IGNORECASE | re.ASCII
            ):
                raise ValueError('unknown or malformed per-requirement option')
            out.append({
                'kind': 'requirement', 'line': n, 'name': r.name, 'key': canonicalize_name(r.name),
                'extras': sorted(r.extras), 'specifier': ','.join(sorted(str(s) for s in r.specifier)),
                'url': r.url, 'marker': ''.join(re.findall(r'"[^"]*"|[^\s"]+', str(r.marker))) if r.marker else None,
            })
        else:
            raise ValueError('standalone requirements options and includes are unsupported')
    return out


def exact_float(source):
    value = float(source)
    if not math.isfinite(value) or Decimal(str(value)) != Decimal(source):
        raise ValueError('decimal outside supported precision')
    return value


def plain(v, depth=0, budget=None):
    import datetime
    if budget is None:
        budget = [MAX_NODES]
    budget[0] -= 1
    if depth > MAX_DEPTH or budget[0] < 0:
        raise ValueError('parsed value exceeds structure limits')
    if isinstance(v, (datetime.date, datetime.time)):
        return v.isoformat()
    if isinstance(v, dict):
        return {plain_key(k): plain(x, depth + 1, budget) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [plain(x, depth + 1, budget) for x in v]
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        if isinstance(v, float) and not math.isfinite(v) or int(v) == v and abs(v) > MAX_SAFE_INTEGER:
            raise ValueError('number outside supported range')
        if isinstance(v, float) and v.is_integer():
            return int(v)
    if isinstance(v, str):
        v.encode('utf-8', errors='strict')
    if v is None or isinstance(v, (str, int, float, bool)):
        return v
    raise ValueError(f'unsupported value type {type(v).__name__}')


def plain_key(key):
    if not isinstance(key, str):
        raise ValueError('map keys must be strings')
    key.encode('utf-8', errors='strict')
    return key


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('duplicate JSON map key')
    return result


def parse(fmt, text):
    if text.startswith('﻿'):
        text = text[1:]
    if fmt in ('csv', 'tsv'):
        return records(text, fmt)
    if fmt == 'json':
        return json.loads(text, object_pairs_hook=unique_object, parse_float=exact_float,
                          parse_constant=lambda c: (_ for _ in ()).throw(ValueError(f'invalid JSON constant {c}')))
    if fmt == 'yaml':
        return load_yaml(text)
    if fmt == 'toml':
        import tomllib
        return tomllib.loads(text, parse_float=exact_float)
    if fmt == 'xml':
        return load_xml(text)
    if fmt == 'requirements':
        return requirements(text)
    if fmt == 'lines':
        return [{'line': i + 1, 'text': t} for i, t in enumerate(split_lines(text))]
    raise ValueError(f'unknown format {fmt}')


def is_scalar(v):
    return v is None or isinstance(v, (str, int, float, bool))


def num_str(x):
    if isinstance(x, float) and x.is_integer() and abs(x) < 1e21:
        return str(int(x))
    return repr(x) if isinstance(x, float) else str(x)


def as_str(v):
    if v is None:
        return 'null'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return num_str(v)
    return v


def num(v):
    if isinstance(v, bool):
        raise ValueError(f'not a number: {json.dumps(v)}')
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, str) and NUM.match(v):
        return plain(exact_float(v.strip()))
    raise ValueError(f'not a number: {json.dumps(v)}')


def canon(v):
    return json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


class Node:
    __slots__ = ('key', 'value')

    def __init__(self, key, value):
        self.key, self.value = key, value


def children(n):
    v = n.value
    if isinstance(v, list):
        return [Node(i, x) for i, x in enumerate(v)]
    if isinstance(v, dict):
        return [Node(k, x) for k, x in v.items()]
    return []


def descendants(n):
    out = []
    stack = [iter(children(n))]
    while stack:
        c = next(stack[-1], None)
        if c is None:
            stack.pop()
            continue
        out.append(c)
        stack.append(iter(children(c)))
    return out


MISSING = object()


def child(v, k):
    if isinstance(v, list):
        return v[k] if isinstance(k, int) and not isinstance(k, bool) and 0 <= k < len(v) else MISSING
    if isinstance(v, dict) and isinstance(k, str):
        return v.get(k, MISSING)
    return MISSING


def select(root, steps):
    nodes = [Node(None, root)]
    for s in steps:
        if s == '*':
            nodes = [c for n in nodes for c in children(n)]
        elif s == '**':
            nodes = [c for n in nodes for c in descendants(n)]
        else:
            keys = s if isinstance(s, list) else [s]
            nxt = [Node(k, c) for n in nodes for k in keys for c in [child(n.value, k)] if c is not MISSING]
            if len(nodes) * len(keys) != len(nxt):
                raise ValueError(f'path step {json.dumps(s)} matched nothing')
            nodes = nxt
        if len(nodes) > MAX_NODES:
            raise ValueError('query selection exceeds node limit')
    return nodes


def get(n, field):
    if field is None:
        return n.value
    if field == '@key':
        return n.key
    cur = n.value
    for k in [field] if isinstance(field, str) else field:
        cur = child(cur, k)
        if cur is MISSING:
            break
    return cur


def compile_re(src, flags):
    return re.compile(src, re.ASCII | (re.IGNORECASE if flags == 'i' else 0))


def evaluate(q, text):
    data = plain(parse(q['format'], text))

    def s_of(v, what):
        if not is_scalar(v):
            raise ValueError(f'{what} needs a scalar')
        return as_str(v)

    def test(n, c):
        op = c['op']
        v = get(n, c.get('field'))
        if op == 'exists':
            return v is not MISSING
        if op == 'missing':
            return v is MISSING
        if v is MISSING:
            return False
        if op in ('<', '<=', '>', '>='):
            a, b = num(v), num(c['value'])
            return {'<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b}[op]
        def equal(x, y):
            if isinstance(x, bool) != isinstance(y, bool):
                return False
            return x == y

        if op == 'contains' and isinstance(v, list):
            return any(is_scalar(x) and equal(x, c['value']) for x in v)
        s = s_of(v, op)
        if op == '==':
            return equal(v, c['value'])
        if op == '!=':
            return not equal(v, c['value'])
        if op == 'in':
            return any(equal(v, x) for x in c['value'])
        if op == 'contains':
            return as_str(c['value']) in s
        if op == 'matches':
            return compile_re(c['value'], c.get('flags')).search(s) is not None
        if op == 'notMatches':
            return compile_re(c['value'], c.get('flags')).search(s) is None
        raise ValueError(f'unknown op {op}')

    where = q.get('where', [])
    nodes = [n for n in select(data, q.get('path', [])) if all(test(n, c) for c in where)]
    spec = q.get('value')

    def project(n):
        if spec is None or isinstance(spec, (str, list)):
            v = get(n, spec)
            if v is MISSING:
                raise ValueError(f'value {json.dumps(spec)} is missing')
            return v
        v = get(n, spec.get('field'))
        if v is MISSING:
            raise ValueError('value field is missing')
        rx = compile_re(spec['regex'], spec.get('flags'))
        m = rx.search(s_of(v, 'regex'))
        g = spec.get('group', 1 if rx.groups else 0)
        if not m or m.group(g) is None:
            raise ValueError('value regex does not match')
        return m.group(g)

    agg = q['agg']

    def one():
        if len(nodes) != 1:
            raise ValueError(f'{agg} needs exactly one node; {len(nodes)} matched')
        return project(nodes[0])

    def uniq(vs):
        seen, out = set(), []
        for v in vs:
            k = canon(v)
            if k not in seen:
                seen.add(k)
                out.append(v)
        return out

    if agg == 'count':
        return len(nodes)
    if agg == 'list':
        return [project(n) for n in nodes]
    if agg == 'distinct':
        return uniq(project(n) for n in nodes)
    if agg == 'countDistinct':
        return len(uniq(project(n) for n in nodes))
    if agg == 'sum':
        total = 0
        for n in nodes:
            term = num(project(n))
            if not isinstance(term, int) or abs(total + term) > MAX_SAFE_INTEGER:
                raise ValueError('sum requires exact safe integer arithmetic')
            total += term
        return total
    if agg in ('min', 'max'):
        if not nodes:
            raise ValueError('no nodes matched')
        xs = [num(project(n)) for n in nodes]
        return min(xs) if agg == 'min' else max(xs)
    if agg in ('first', 'last'):
        if not nodes:
            raise ValueError('no nodes matched')
        return project(nodes[0 if agg == 'first' else -1])
    if agg == 'one':
        return one()
    if agg == 'size':
        v = one()
        if isinstance(v, (list, dict)):
            return len(v)
        raise ValueError('size needs an array or a map')
    if agg == 'keys':
        v = one()
        if not isinstance(v, dict):
            raise ValueError('keys needs a map')
        return list(v.keys())
    if agg == 'mode':
        counts = {}
        for v in (project(n) for n in nodes):
            k = canon(v)
            counts[k] = (v, counts.get(k, (v, 0))[1] + 1)
        if not counts:
            raise ValueError('no nodes matched')
        top = max(c for _, c in counts.values())
        winners = [v for v, c in counts.values() if c == top]
        if len(winners) != 1:
            raise ValueError(f'{len(winners)} values tie at {top}')
        return winners[0]
    if agg in ('argmax', 'argmin'):
        if not nodes:
            raise ValueError('no nodes matched')
        scored = []
        for n in nodes:
            b = get(n, q['by'])
            if b is MISSING:
                raise ValueError('by is missing')
            scored.append((num(b), n))
        top = (max if agg == 'argmax' else min)(s for s, _ in scored)
        winners = [n for s, n in scored if s == top]
        if len(winners) != 1:
            raise ValueError(f'{len(winners)} nodes tie at {top}')
        return project(winners[0])
    raise ValueError(f'unknown agg {agg}')


def main():
    request = json.load(sys.stdin)
    try:
        value = plain(evaluate(request['query'], request['text']))
        out = json.dumps({'value': value}, allow_nan=False, ensure_ascii=False)
    except Exception as e:  # every failure is reported, the engine abstains
        out = json.dumps({'error': f'{type(e).__name__}: {e}'})
    sys.stdout.write(out)


if __name__ == '__main__':
    main()

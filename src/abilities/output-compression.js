const limit = 1024 * 1024;
const maxDepth = 64;
const fits = (text) => typeof text === 'string' && Buffer.byteLength(text) <= limit;
const formats = ['text', 'json', 'json-tables', 'line-dictionary'];

export const outputCompressTool = {
  name: 'abilities_compress_output',
  description: 'Compact JSON or logs without dropping values or lines. Return a text view and the format needed to expand it.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { type: 'object', additionalProperties: false, required: ['text'],
    properties: { text: { type: 'string', maxLength: limit } } },
};

export const outputExpandTool = {
  name: 'abilities_expand_output',
  description: 'Expand a view from abilities_compress_output. Restores log bytes and JSON content without insignificant whitespace.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { type: 'object', additionalProperties: false, required: ['format', 'text'],
    properties: { format: { type: 'string', enum: formats }, text: { type: 'string', maxLength: limit } } },
};

function minifyJson(text) {
  return text.replace(/"(?:\\[\s\S]|[^"\\])*"|[ \t\r\n]+/g, (token) => token[0] === '"' ? token : '');
}

function encodeTables(node, depth = 0) {
  if (depth > maxDepth) throw new Error('JSON too deeply nested for tables');
  if (!node || typeof node !== 'object') return node;
  if (!Array.isArray(node)) {
    if (Object.hasOwn(node, '$columns') || Object.hasOwn(node, '$rows') || Object.hasOwn(node, '$rowCount')) {
      throw new Error('reserved table key');
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, encodeTables(value, depth + 1)]));
  }
  const elements = node.map((value) => encodeTables(value, depth + 1));
  const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
  if (elements.length < 2 || !node.every(record)) return elements;
  const columns = Object.keys(elements[0]);
  if (!columns.length || !elements.every((row) => {
    const keys = Object.keys(row);
    return keys.length === columns.length && keys.every((key, index) => key === columns[index]);
  })) return elements;
  const table = { $columns: columns, $rowCount: elements.length, $rows: elements.map((row) => columns.map((column) => row[column])) };
  return Buffer.byteLength(JSON.stringify(table)) < Buffer.byteLength(JSON.stringify(elements)) ? table : elements;
}

function encodeLines(text) {
  const prefixOf = (line) => line.match(/^[^:\r\n]{1,36}:[ \t]*/)?.[0];
  const lines = text.split('\n');
  const counts = new Map();
  for (const line of lines) {
    for (const entry of new Set([line, prefixOf(line)])) {
      if (entry?.length >= 6) counts.set(entry, (counts.get(entry) ?? 0) + 1);
    }
  }
  const dictionary = [];
  const ids = new Map();
  const reference = (entry) => {
    if (!ids.has(entry)) {
      ids.set(entry, dictionary.length);
      dictionary.push(entry);
    }
    return ids.get(entry);
  };
  const rows = lines.map((line) => {
    if ((counts.get(line) ?? 0) >= 3) return reference(line);
    const prefix = prefixOf(line);
    if (prefix?.length >= 9 && (counts.get(prefix) ?? 0) >= 3) {
      return [reference(prefix), line.slice(prefix.length)];
    }
    return line;
  });
  return JSON.stringify({ dictionary, lines: rows });
}

export function compressOutput({ text }) {
  if (!fits(text)) throw new Error('text must be a string up to 1 MiB');
  const inputBytes = Buffer.byteLength(text);
  let view = text;
  let format = 'text';
  let parsed;
  try { parsed = JSON.parse(text); } catch {}
  if (parsed !== undefined) {
    view = minifyJson(text);
    format = 'json';
    try {
      // Reserialization must preserve every non-whitespace token, including numbers and key order.
      if (JSON.stringify(parsed) === view) {
        const encoded = JSON.stringify(encodeTables(parsed));
        if (Buffer.byteLength(encoded) < Buffer.byteLength(view)) {
          const expanded = expandOutput({ format: 'json-tables', text: encoded }).text;
          if (expanded === view) { view = encoded; format = 'json-tables'; }
        }
      }
    } catch { /* Keep lexical JSON when the table representation cannot be proved. */ }
  } else if (text.includes('\n')) {
    const encoded = encodeLines(text);
    if (Buffer.byteLength(encoded) < inputBytes &&
        expandOutput({ format: 'line-dictionary', text: encoded }).text === text) {
      view = encoded;
      format = 'line-dictionary';
    }
  }
  return { format, text: view, inputBytes, outputBytes: Buffer.byteLength(view) };
}

export function expandOutput({ format, text }) {
  if (!fits(text)) throw new Error('text must be a string up to 1 MiB');
  if (!formats.includes(format)) throw new Error('unknown output format');
  if (format === 'text' || format === 'json') return { text };
  const data = JSON.parse(text);
  const parts = [];
  let size = 0;
  const append = (value) => {
    size += Buffer.byteLength(value);
    if (size > limit) throw new Error('expanded output exceeds 1 MiB');
    parts.push(value);
  };
  const separated = (values, write) => values.forEach((value, index) => {
    if (index) append(',');
    write(value, index);
  });

  if (format === 'line-dictionary') {
    const { dictionary, lines } = data ?? {};
    if (!Array.isArray(dictionary) || !dictionary.every((value) => typeof value === 'string') || !Array.isArray(lines)) {
      throw new Error('invalid line dictionary');
    }
    const entry = (index) => {
      if (!Number.isInteger(index) || index < 0 || index >= dictionary.length) throw new Error('invalid dictionary reference');
      return dictionary[index];
    };
    for (const [index, line] of lines.entries()) {
      if (index) append('\n');
      if (typeof line === 'string') append(line);
      else if (typeof line === 'number') append(entry(line));
      else if (Array.isArray(line) && line.length === 2 && typeof line[1] === 'string') {
        append(entry(line[0]));
        append(line[1]);
      } else throw new Error('invalid dictionary line');
    }
  } else {
    const write = (node, depth) => {
      if (depth > maxDepth) throw new Error('too deeply nested JSON tables');
      if (Array.isArray(node)) {
        append('[');
        separated(node, (item) => write(item, depth + 1));
        append(']');
      } else if (node && typeof node === 'object') {
        if (Object.hasOwn(node, '$columns') || Object.hasOwn(node, '$rows')) {
          const { $columns: columns, $rows: rows } = node;
          const hasCount = Object.hasOwn(node, '$rowCount');
          if (Object.keys(node).length !== (hasCount ? 3 : 2) || !Array.isArray(columns) || !Array.isArray(rows) ||
              (hasCount && node.$rowCount !== rows.length) ||
              !columns.every((key) => typeof key === 'string') || new Set(columns).size !== columns.length) {
            throw new Error('invalid JSON table');
          }
          append('[');
          separated(rows, (row) => {
            if (!Array.isArray(row) || row.length !== columns.length) throw new Error('invalid JSON table row');
            append('{');
            separated(columns, (key, index) => {
              append(JSON.stringify(key) + ':');
              write(row[index], depth + 2);
            });
            append('}');
          });
          append(']');
        } else {
          append('{');
          separated(Object.entries(node), ([key, value]) => {
            append(JSON.stringify(key) + ':');
            write(value, depth + 1);
          });
          append('}');
        }
      } else append(JSON.stringify(node));
    };
    write(data, 0);
  }
  return { text: parts.join('') };
}

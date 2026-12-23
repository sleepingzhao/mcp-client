"""Run the response adapter in Node when available. No browser packages needed."""

import shutil
import subprocess
import unittest
from pathlib import Path


@unittest.skipUnless(shutil.which("node"), "Requires Node.js for frontend checks")
class Tables(unittest.TestCase):
    def test_records_and_csv(self):
        adapter = (Path(__file__).resolve().parents[1] / "static/table.js").read_text(
            encoding="utf-8"
        )
        checks = r'''
const assert = require("node:assert/strict");
const rows = [{city:"杭州", price:0},{city:"武汉", paid:false}];
for(const value of [rows,{items:rows},{data:rows},{data:{items:rows}},{data:{rows}}]) {
  const model = recordsFor(value);
  assert.deepEqual(model.columns,["city","price","paid"]);
  assert.equal(model.rows,rows);
  assert.equal(model.declared,false);
}
const empty=recordsFor({columns:["id"],rows:[]});
assert.equal(empty.declared,true);
assert.equal(empty.rows.length,0);
assert.equal(recordsFor({columns:["id"],rows:[{id:1}],truncated:true}).truncated,true);
for(const unsupported of [null,[],[null],[[1]],{items:[1,2]},Array(20001).fill({id:1})]) {
  assert.equal(recordsFor(unsupported),null);
}
assert.equal(csvCell(false),'"false"');
assert.equal(csvCell(-1),'"-1"');
assert.equal(csvCell(null),'"null"');
assert.equal(csvCell(undefined),'""');
assert.equal(csvCell('a,"b"'),'"a,""b"""');
for(const label of [' =1','+3','@foo','-1','＝3','\tfoo']) {
  assert.equal(csvCell(label),'"\''+label+'"');
}
'''
        subprocess.run(["node", "-"], input=adapter + checks, text=True, check=True)

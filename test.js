// Headless checks for the parser, layout and mutations: `npm test`.
const ts=require("typescript"),fs=require("fs"),path=require("path");
const dir=__dirname;
const out=path.join(require("os").tmpdir(),"arneson-test");fs.mkdirSync(out,{recursive:true});
for(const f of ["outline.ts","ops.ts"]){
  const js=ts.transpileModule(fs.readFileSync(path.join(dir,f),"utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2018}}).outputText;
  fs.writeFileSync(path.join(out,f.replace(".ts",".js")),js);
}
const O=require(out+"/outline.js"), ops=require(out+"/ops.js");
let pass=0,fail=0;
const ok=(name,cond,extra)=>{cond?(pass++,console.log("  ok  "+name)):(fail++,console.log("  FAIL "+name,extra??""))};

const src=fs.readFileSync(path.join(dir,"..","..","..","arneson-notes","outline.md"),"utf8");
const base=()=>O.parse(src);

console.log("\n# layout invariants");
{
  const L=O.layout(base());
  const stranger=L.chunks.find(c=>c.node.title.startsWith("A stranger"));
  const klara=L.chunks.find(c=>c.node.title.startsWith("Klara"));
  const hero=L.chunks.find(c=>c.node.title.startsWith("Hero"));
  ok("first chunks of a chapter are parallel", stranger.row===klara.row,[stranger.row,klara.row]);
  ok("second chunk of a thread is below", hero.row===stranger.row+1);
  ok("adjacent multi-thread chunk spans", stranger.span===2);
  ok("rows restart under a break", L.chunks.find(c=>c.node.title==="What came before").row===0);
  ok("chain for thread 1 is ordered", L.chains.get(1).map(c=>c.node.title).join("|")==="What came before|A stranger arrives in town");
}

console.log("\n# non-adjacent threads reach instead of spanning");
{
  const d=base();
  // threads 1 and 3, with 2's column between them
  d.nodes.find(n=>n.title&&n.title.startsWith("A stranger")).threads=[1,3];
  const L=O.layout(d);
  const c=L.chunks.find(c=>c.node.title.startsWith("A stranger"));
  ok("does not span the gap", c.span===1&&c.col===0);
  ok("reaches column 2", JSON.stringify(c.reach)==="[2]");
}

console.log("\n# mutations");
{
  const d=base();
  const i=d.nodes.findIndex(n=>n.title&&n.title.startsWith("A stranger"));
  const made=ops.insertAfter(d,i,d.nodes[i].threads);
  ok("new chunk inherits threads", JSON.stringify(d.nodes[made].threads)==="[1,2]");
  ok("new chunk lands directly after", made===i+1);
}
{
  const d=base();
  const i=d.nodes.findIndex(n=>n.title&&n.title.startsWith("A stranger"));
  ops.narrowTo(d,i,2);
  ok("narrowing collapses a span", JSON.stringify(d.nodes[i].threads)==="[2]");
}
{
  const d=base();
  const i=d.nodes.findIndex(n=>n.title&&n.title.startsWith("Hero"));
  ops.addThreadTo(d,i,1);
  ok("added thread sorts into column order", JSON.stringify(d.nodes[i].threads)==="[1,2]");
  ops.addThreadTo(d,i,1);
  ok("adding twice is a no-op", d.nodes[i].threads.length===2);
}
{
  const d=base();
  ok("delete is blocked while carried", ops.deleteThread(d,1)===2,ops.deleteThread(d,1));
  ok("thread survives the block", d.threads.length===3);
  const fresh=ops.addThread(d);
  ok("new thread gets an unused id", fresh.id===4);
  ok("unused thread deletes", ops.deleteThread(d,fresh.id)===0 && d.threads.length===3);
}
{
  const d=base();
  const from=d.nodes.findIndex(n=>n.title&&n.title.startsWith("Klara"));
  const to=d.nodes.findIndex(n=>n.title&&n.title.startsWith("A stranger"));
  const landed=ops.moveNode(d,from,to);
  ok("reorder moves the node", d.nodes[landed].title.startsWith("Klara"));
  ok("nothing is lost in a move", d.nodes.filter(n=>n.kind==="chunk").length===5);
}

console.log("\n# round-trip after edits");
{
  const d=base();
  ops.insertAfter(d,0,[1]);
  ops.addThread(d);
  const once=O.serialize(d), twice=O.serialize(O.parse(once));
  ok("serialize is idempotent", once===twice);
  ok("edited doc still parses to same node count", O.parse(once).nodes.length===d.nodes.length);
}
{
  const empty=O.serialize(O.emptyDoc());
  ok("empty doc round-trips", O.serialize(O.parse(empty))===empty, JSON.stringify(empty));
}
{
  const junk=O.parse("# Title: X\n## Outline\n- %%bogus:thing%%\n- real chunk\n\t- %%thread:1%%\n");
  ok("unknown marker preserved", junk.nodes[0].kind==="unparsed");
  ok("preserved verbatim", O.serialize(junk).includes("%%bogus:thing%%"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);

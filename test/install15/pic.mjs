import fs from 'node:fs';
const D='/home/claude/w/kit/dist/kitchen/';
const {openKitchenUI}=await import(D+'prompt.js'), {toolMenu}=await import(D+'install-answers.js'), {readTemplateDeclaration,templateFor}=await import(D+'decl.js');
const t=readTemplateDeclaration(fs.readFileSync('/home/claude/w/gen/out/template.yaml','utf8')), ui=openKitchenUI({unsafe:()=>false,register(){}},process.argv[2]==='plain');
const m=toolMenu(t.install.prompts,t,()=>undefined,(process.argv[3]??'').split(',')); await ui.interview.tools('What may the agent use?',m); console.log(JSON.stringify(m.off())); ui.interview.close();

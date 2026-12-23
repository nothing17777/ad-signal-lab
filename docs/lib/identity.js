// Generated from src/identity.ts by npm run site. Do not edit.
/** Union-find: identifiers seen together on one event belong to one person. */
export class Identity {
          parent = new Map                ();

  find(id        )         {
    let root = id;
    for (let up; (up = this.parent.get(root)) !== undefined; ) root = up;
    // Path compression keeps later lookups short.
    for (let node = id; node !== root; ) {
      const next = this.parent.get(node) ;
      this.parent.set(node, root);
      node = next;
    }
    return root;
  }

  link(ids          )       {
    for (let i = 1; i < ids.length; i++) {
      const a = this.find(ids[0] );
      const b = this.find(ids[i] );
      if (a !== b) this.parent.set(b, a);
    }
  }
}

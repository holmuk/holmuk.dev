(() => {
  const root = document.documentElement;
  const diagrams = Array.from(document.querySelectorAll(".mermaid-diagram"), node => ({
    node,
    source: node.querySelector("pre").textContent,
  }));

  async function render() {
    const theme = root.dataset.theme === "dark" ? "dark" : "default";
    mermaid.initialize({ startOnLoad: false, theme, suppressErrorRendering: true });

    for (const [index, { node, source }] of diagrams.entries()) {
      try {
        const { svg } = await mermaid.render(`diagram-${index}`, source);
        node.innerHTML = svg;
      } catch (error) {
        console.error("Could not render Mermaid diagram", error);
      }
    }
  }

  // Serialize renders because Mermaid shares its theme across diagrams.
  let pending = render();
  new MutationObserver(() => {
    pending = pending.then(render);
  }).observe(root, { attributeFilter: ["data-theme"] });
})();

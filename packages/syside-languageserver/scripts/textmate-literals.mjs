import fs from "node:fs";

const literals = {
    patterns: [
        {
            name: "comment.block.documentation",
            begin: "/\\*",
            end: "\\*/",
        },
        {
            name: "string.quoted.double",
            begin: '"',
            end: '"',
        },
        {
            name: "entity.name.quoted",
            begin: "'",
            end: "'",
            patterns: [{ match: "\\\\.", name: "constant.character.escape" }],
        },
    ],
};

for (const language of ["kerml", "sysml"]) {
    const file = `syntaxes/${language}.tmLanguage.json`;
    const grammar = JSON.parse(fs.readFileSync(file, "utf8"));
    const scoped = (patterns) =>
        patterns.map((pattern) => ({ ...pattern, name: `${pattern.name}.${language}` }));
    grammar.repository.literals = {
        patterns: scoped(literals.patterns).map((pattern) => ({
            ...pattern,
            patterns: pattern.patterns && scoped(pattern.patterns),
        })),
    };
    grammar.patterns.splice(1, 0, { include: "#literals" });
    fs.writeFileSync(file, JSON.stringify(grammar, null, 2) + "\n");
}

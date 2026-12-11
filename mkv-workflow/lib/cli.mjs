export function parseArgs(argv = process.argv.slice(2)) {
  const options = {};
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const name = token.slice(2);
    if (name.includes("=")) {
      const split = name.indexOf("=");
      options[name.slice(0, split)] = name.slice(split + 1);
      continue;
    }
    const following = argv[index + 1];
    if (following && !following.startsWith("--")) {
      options[name] = following;
      index += 1;
    } else {
      options[name] = true;
    }
  }
  return { options, positional };
}

export function inputArgument(parsed) {
  return parsed.options.input || parsed.positional[0] || null;
}

export async function cli(main) {
  try {
    await main();
  } catch (error) {
    console.error("ERROR: " + (error?.message ?? String(error)));
    process.exitCode = 1;
  }
}

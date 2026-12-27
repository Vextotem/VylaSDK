// No provider argument runs the offline suite. Preserve the original live CLI.
if (process.argv[2]) await import('./index.js');
else await import('./providers.test.js');

import { TaskAgent } from "./agent.js";

(async () => {
    try {
        const agent = new TaskAgent({
            geminiApiKey: process.env.GEMINI_API_KEY
        });

        console.log("Agent initialized!");

        const response = await agent.processQuery("Hello, what can you do?");
        console.log("Agent response:");
        console.log(response);

    } catch (err) {
        console.error("Error running test-agent.js:", err);
    }
})();
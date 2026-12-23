// Internal settings, not part of the public API. Tests change them to run without waiting.
module.exports = {
    // How many times a request is sent before giving up
    attempts: 20,
    // Pause between two attempts, in milliseconds
    delay: 3000,
    // How many times GetStatus asks the main status URL about a task it does not know
    unknownTaskAttempts: 5
};

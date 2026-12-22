Compare the best Free Allowance, Subscription, and Paid API models for a Gas City role, task, and quality-loss tolerance class.

Usage:
  gc freerouter recommend [--role mayor|polecat|refinery|witness|deacon|dog] [--task TYPE] [--tolerance critical|strict|moderate|lenient] [--project NAME] [--prompt-tokens N] [--no-train] [--json]

Models that cannot take a request of the needed size are left out and listed. Without --prompt-tokens the usual size for the role counts, for example about 33,000 tokens for a builder (polecat). Groq's free plan takes at most 11,000.
With --project, the models that the project avoids or that are below its minimum level are left out too.

Examples:
  gc freerouter recommend --role polecat --tolerance moderate
  gc freerouter recommend --role polecat --prompt-tokens 8000
  gc freerouter recommend --role mayor --tolerance critical --no-train
  gc freerouter recommend --role witness --task fast-patrol --tolerance lenient

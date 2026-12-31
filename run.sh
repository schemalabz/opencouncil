#!/usr/bin/env bash

# Script to run docker compose with different configurations

# Default configuration
MODE="dev"
USE_LOCAL_DB="true"
ENV_FILE=".env"
DETACHED=""
EXTRA_OPTIONS=""
APP_PORT=""
PRISMA_STUDIO_PORT=""
DB_PORT=""
NETWORK_NAME=""

# Track the last used configuration
LAST_CONFIG_FILE=".last_docker_config"

# Function to check if a port is in use
function is_port_in_use() {
    local port=$1
    # Check if port is in use using multiple methods for reliability
    if command -v lsof &> /dev/null; then
        lsof -i :$port -sTCP:LISTEN -t &> /dev/null
        return $?
    elif command -v ss &> /dev/null; then
        ss -ltn | grep -q ":$port " &> /dev/null
        return $?
    elif command -v netstat &> /dev/null; then
        netstat -tuln | grep -q ":$port " &> /dev/null
        return $?
    else
        # Fallback: try to bind to the port using bash
        (echo >/dev/tcp/localhost/$port) &>/dev/null
        return $?
    fi
}

# Function to find the next available port starting from a base port
function find_available_port() {
    local base_port=$1
    local max_attempts=${2:-20}  # Try up to 20 ports
    local current_port=$base_port
    
    for ((i=0; i<max_attempts; i++)); do
        if ! is_port_in_use $current_port; then
            echo $current_port
            return 0
        fi
        ((current_port++))
    done
    
    # If we couldn't find an available port, return the base port and let Docker fail with a clear error
    echo $base_port
    return 1
}

# Function to safely clean Docker resources specific to our app
function clean_resources() {
    # Docker Compose uses directory name as the default project name
    # This matches the behavior of 'docker compose up' without -p flag
    local project_name=$(basename $(pwd) | tr '[:upper:]' '[:lower:]' | tr ' ' '-')
    
    echo "🧹 Cleaning up Docker resources for project: $project_name"
    
    # Stop and remove containers, networks, and volumes
    # The -p flag tells docker compose to remove all resources labeled with this project name
    # The --remove-orphans flag cleans up any containers not defined in the compose files
    docker compose -p "$project_name" down -v --remove-orphans 2>/dev/null || {
        echo "⚠️  Note: Some resources may not have existed (this is normal if containers weren't running)"
    }

    # Remove the configuration tracking file
    rm -f "$LAST_CONFIG_FILE"

    echo "✨ Cleanup complete! All Docker resources for this worktree have been removed."
}

# Function to check if configuration has changed
check_config_changed() {
    local current_config="MODE=$MODE:USE_LOCAL_DB=$USE_LOCAL_DB:NETWORK_NAME=$NETWORK_NAME"
    
    if [ -f "$LAST_CONFIG_FILE" ]; then
        local last_config=$(cat "$LAST_CONFIG_FILE")
        if [ "$current_config" != "$last_config" ]; then
            echo "🔄 Configuration changed, recreating containers..."
            # Force recreation of containers (not just rebuild) when network changes
            EXTRA_OPTIONS="$EXTRA_OPTIONS --force-recreate"
            echo "$current_config" > "$LAST_CONFIG_FILE"
            
            return 0
        fi
    else
        echo "$current_config" > "$LAST_CONFIG_FILE"
        return 1
    fi
    return 1
}

# Help function
function show_help {
  echo "Usage: ./run.sh [options] -- [docker compose options]"
  echo "Options:"
  echo "  --prod               Run in production mode"
  echo "  --dev                Run in development mode (default)"
  echo "  --local-db           Use the local dockerized database (with auto-migration and seeding)"
  echo "  --remote-db          Use a remote/external database (with auto-migration but NO seeding)"
  echo "  --env FILE           Specify the environment file (default: .env)"
  echo "  --detached, -d       Run in detached mode (background)"
  echo "  --help               Show this help message"
  echo "Port configuration (for running multiple instances):"
  echo "  --auto-port          Find an available port for each one that you do not set (default)"
  echo "  --app-port PORT      Set the app port explicitly"
  echo "  --prisma-port PORT   Set the Prisma Studio port explicitly"
  echo "  --db-port PORT       Set the database port explicitly"
  echo "Network configuration:"
  echo "  --network NAME       Set custom network name (default: opencouncil-net)"
  echo "                       Custom names are prefixed: opencouncil-net-NAME"
  echo "                       Can also be set via NETWORK_NAME env var in .env file"
  echo "Helper commands:"
  echo "  --clean              Remove all Docker resources for this worktree (containers, volumes, networks)"
  echo ""
  echo "Any options after -- will be passed directly to docker compose."
  echo "Examples:"
  echo "  ./run.sh -- --build               # Force rebuild of all containers"
  echo "  ./run.sh -- -V                    # Show docker compose version"
  echo "  ./run.sh --prod --remote-db -- --build --no-cache  # Build with no cache in prod mode"
  echo "  ./run.sh                          # Automatically finds available ports"
  echo "  ./run.sh --app-port 3001 --db-port 5433           # Use specific ports"
  echo "  ./run.sh --network feature-auth                   # Use custom network"
  echo "  NETWORK_NAME=feature-auth ./run.sh                # Alternative using env var"
  exit 0
}

# Parse command line arguments
while [[ "$#" -gt 0 ]]; do
    case $1 in
        --prod) MODE="prod" ;;
        --dev) MODE="dev" ;;
        --local-db) USE_LOCAL_DB="true" ;;
        --remote-db) USE_LOCAL_DB="false" ;;
        --env) ENV_FILE="$2"; shift ;;
        --detached|-d) DETACHED="-d" ;;
        --auto-port) ;; # The default. Kept for the commands that people know
        --app-port) APP_PORT="$2"; shift ;;
        --prisma-port) PRISMA_STUDIO_PORT="$2"; shift ;;
        --db-port) DB_PORT="$2"; shift ;;
        --network) NETWORK_NAME="$2"; shift ;;
        --help) show_help ;;
        --clean)
            clean_resources
            exit 0
            ;;
        --) shift; EXTRA_OPTIONS="$*"; break ;; # The rest goes to docker compose
        *) echo "Unknown parameter: $1"; show_help ;;
    esac
    shift
done

# postgis/postgis, the default of docker-compose.yml, has no image for ARM.
case "$(uname -m)" in
    arm64|aarch64) export POSTGIS_IMAGE="imresamu/postgis:16-3.5" ;;
esac

# Give each port that no flag sets the first free port from its default
function choose_port() {
    local name=$1 default_port=$2 label=$3 port
    [ -n "${!name}" ] && return
    port=$(find_available_port "$default_port") || echo "   ⚠️  Could not find an available port for $label, trying $default_port anyway"
    [ "$port" = "$default_port" ] || echo "   ℹ️  Port $default_port is in use, using $port for $label instead"
    printf -v "$name" '%s' "$port"
}
choose_port APP_PORT 3000 "app"
choose_port PRISMA_STUDIO_PORT 5555 "Prisma Studio"
if [ "$USE_LOCAL_DB" = "true" ]; then
    choose_port DB_PORT 5432 "database"
fi
DB_PORT="${DB_PORT:-5432}"

# Handle network name - add prefix for custom networks
if [ -z "$NETWORK_NAME" ]; then
    NETWORK_NAME="opencouncil-net"
    NETWORK_EXTERNAL="true"  # Shared network should be external
elif [ "$NETWORK_NAME" != "opencouncil-net" ]; then
    # Add prefix to custom network names
    NETWORK_NAME="opencouncil-net-${NETWORK_NAME}"
    NETWORK_EXTERNAL="false"  # Custom networks are managed by this instance
fi

# Export variables for docker compose
export USE_LOCAL_DB=$USE_LOCAL_DB
export ENV_FILE=$ENV_FILE
export APP_PORT=$APP_PORT
export PRISMA_STUDIO_PORT=$PRISMA_STUDIO_PORT
export DB_PORT=$DB_PORT
export NETWORK_NAME=$NETWORK_NAME
export NETWORK_EXTERNAL=$NETWORK_EXTERNAL

# Load environment variables from the specified env file
if [ -f "$ENV_FILE" ]; then
    source "$ENV_FILE"
    
    # Print database connection information
    echo "🔍 Database connection information:"
    
    if [ "$USE_LOCAL_DB" = "true" ]; then
        echo "   Using LOCAL dockerized database with:"
        echo "   - Database User: $DATABASE_USER"
        echo "   - Database Name: $DATABASE_NAME"
        echo "   - Database Password: ${DATABASE_PASSWORD:0:1}**** (first character only for security)"
        echo "   - Database operations: WILL auto-migrate and seed"
    else
        # Check for required environment variables
        if [ -z "$DATABASE_URL" ] || [ -z "$DIRECT_URL" ]; then
            echo "❌ Error: DATABASE_URL and DIRECT_URL must be defined when using remote database"
            exit 1
        else
            # Mask the password in the URL for security
            MASKED_URL=$(echo $DATABASE_URL | sed -E 's/\/\/([^:]+):([^@]+)@/\/\/\1:****@/')
            echo "   Using REMOTE database with:"
            echo "   - Database URL: $MASKED_URL"
            echo "   - Database operations: WILL auto-migrate but will NOT seed"
        fi
    fi
    echo ""
else
    echo "Warning: Environment file $ENV_FILE not found. Using default environment variables."
fi

# Print port configuration
echo "🔌 Port configuration:"
echo "   - App: http://localhost:$APP_PORT"
if [ "$MODE" = "dev" ]; then
    echo "   - Prisma Studio: http://localhost:$PRISMA_STUDIO_PORT"
fi
if [ "$USE_LOCAL_DB" = "true" ]; then
    echo "   - Database: localhost:$DB_PORT"
fi
echo ""

# Print network configuration
echo "📡 Network configuration:"
echo "   - Using network: $NETWORK_NAME"
echo ""

# If there are extra options, show them
if [ ! -z "$EXTRA_OPTIONS" ]; then
    echo "🛠️ Using additional docker compose options: $EXTRA_OPTIONS"
fi

# Determine which profiles to use
PROFILES=""
if [ "$MODE" = "prod" ]; then
  PROFILES="--profile prod"
  if [ "$USE_LOCAL_DB" = "true" ]; then
    echo "🚀 Running PRODUCTION mode with LOCAL database..."
    PROFILES="$PROFILES --profile with-db"
  else
    echo "🚀 Running PRODUCTION mode with REMOTE database..."
  fi
else # dev mode
  PROFILES="--profile dev"
  if [ "$USE_LOCAL_DB" = "true" ]; then
    echo "🔧 Running DEVELOPMENT mode with LOCAL database..."
    PROFILES="$PROFILES --profile with-db"
  else
    echo "🔧 Running DEVELOPMENT mode with REMOTE database..."
  fi
fi

# Check if configuration changed and force rebuild if necessary
check_config_changed

# Ensure the Docker network exists (only for external/shared networks)
if [ "$NETWORK_EXTERNAL" = "true" ]; then
    if ! docker network inspect "$NETWORK_NAME" &>/dev/null; then
        echo "📡 Creating shared Docker network: $NETWORK_NAME"
        # Create network, but ignore error if it was created by another instance simultaneously
        docker network create "$NETWORK_NAME" 2>/dev/null || true
        # Verify it exists now (in case another instance created it)
        if ! docker network inspect "$NETWORK_NAME" &>/dev/null; then
            echo "❌ Failed to create or access network: $NETWORK_NAME"
            exit 1
        fi
    fi
fi

# Run docker compose with profiles
COMPOSE_FILES="-f docker-compose.yml"

docker compose --env-file $ENV_FILE $COMPOSE_FILES $PROFILES up $DETACHED $EXTRA_OPTIONS
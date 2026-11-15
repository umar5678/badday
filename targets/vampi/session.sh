# What one user does in VAmPI, through an API client: register, log in, add a book, look at the list, open the book.
base=$1; user=bd$2
json='Content-Type: application/json'
curl -s -o /dev/null -X POST "$base/users/v1/register" -H "$json" -d "{\"username\":\"$user\",\"password\":\"pw-$user\",\"email\":\"$user@example.test\"}"
token=$(curl -s -X POST "$base/users/v1/login" -H "$json" -d "{\"username\":\"$user\",\"password\":\"pw-$user\"}" | sed 's/.*"auth_token": *"\([^"]*\)".*/\1/')
curl -s -o /dev/null -X POST "$base/books/v1" -H "$json" -H "Authorization: Bearer $token" -d "{\"book_title\":\"The diary of $user\",\"secret\":\"a secret of $user\"}"
curl -s -o /dev/null "$base/books/v1"
curl -s -o /dev/null "$base/books/v1/The%20diary%20of%20$user" -H "Authorization: Bearer $token"

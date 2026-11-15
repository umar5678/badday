# What one customer does in the Juice Shop: sign up, log in, add a delivery address, look at the
# address list, open the address, change it, add a second one and delete it.
base=$1; user=bd$2
json='Content-Type: application/json'
curl -s -o /dev/null -X POST "$base/api/Users" -H "$json" -d "{\"email\":\"$user@example.test\",\"password\":\"badday-$user-12345\",\"passwordRepeat\":\"badday-$user-12345\",\"securityQuestion\":{\"id\":1},\"securityAnswer\":\"x\"}"
token=$(curl -s -X POST "$base/rest/user/login" -H "$json" -d "{\"email\":\"$user@example.test\",\"password\":\"badday-$user-12345\"}" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
auth="Authorization: Bearer $token"
address() { curl -s -X POST "$base/api/Addresss" -H "$json" -H "$auth" -d "{\"country\":\"NL\",\"fullName\":\"$1\",\"mobileNum\":1234567,\"zipCode\":\"1011\",\"streetAddress\":\"Dam 1\",\"city\":\"Amsterdam\",\"state\":\"NH\"}" | sed -n 's/.*"data":{"id":\([0-9]*\).*/\1/p'; }
id=$(address "Home of $user")
curl -s -o /dev/null "$base/api/Addresss" -H "$auth"
curl -s -o /dev/null "$base/api/Addresss/$id" -H "$auth"
curl -s -o /dev/null -X PUT "$base/api/Addresss/$id" -H "$json" -H "$auth" -d "{\"fullName\":\"Office of $user\"}"
second=$(address "Old flat of $user")
curl -s -o /dev/null -X DELETE "$base/api/Addresss/$second" -H "$auth"
